import { useState, useEffect, useRef, useCallback } from "react";

// ═══════════════════════════════════════════════
//  물리 파라미터 (런타임 조정 가능)
// ═══════════════════════════════════════════════
const DEFAULT_PARAMS = {
  dustRate: 0.0008,
  dustVariance: 0.25,
  maxDust: 4.0,
  cleanIrradiance: 1000,
  attenuationCoeff: 0.22,
  sensorNoise: 0.015,
  epVoltage: 1200,
  removalEff: 0.55,
  epPowerPerCell: 0.15,
  epCycleTicks: 5,
  epCooldown: 12,
  epEdgeEject: 0.85,
  epTransferRatio: 0.5,
  epPhaseDelay: 3,
  threshold: 0.88,
  criticalThreshold: 0.72,
  cellArea: 0.024,
  cellEff: 0.22,
  soilingCoeff: 0.06,
};

const GRID = 3;

const CELL_TYPE = {};
for (let r = 0; r < GRID; r++)
  for (let c = 0; c < GRID; c++) {
    const k = `${r},${c}`;
    if (r === 1 && c === 1) CELL_TYPE[k] = "sensor";
    else if ((r + c) % 2 === 1) CELL_TYPE[k] = "edge";
    else CELL_TYPE[k] = "corner";
  }

const OUTWARD = {
  "0,0": { dr: -1, dc: -1, arrow: "↖" },
  "0,1": { dr: -1, dc: 0, arrow: "↑" },
  "0,2": { dr: -1, dc: 1, arrow: "↗" },
  "1,0": { dr: 0, dc: -1, arrow: "←" },
  "1,2": { dr: 0, dc: 1, arrow: "→" },
  "2,0": { dr: 1, dc: -1, arrow: "↙" },
  "2,1": { dr: 1, dc: 0, arrow: "↓" },
  "2,2": { dr: 1, dc: 1, arrow: "↘" },
};

const PHASE_CELLS = {
  0: [[1, 1]],
  1: [[0, 1], [1, 0], [1, 2], [2, 1]],
  2: [[0, 0], [0, 2], [2, 0], [2, 2]],
};

function initGrid(params) {
  const g = [];
  for (let r = 0; r < GRID; r++) {
    const row = [];
    for (let c = 0; c < GRID; c++) {
      row.push({
        dust: 0,
        dustRate: params.dustRate * (1 + (Math.random() - 0.5) * params.dustVariance),
        type: CELL_TYPE[`${r},${c}`],
        epActive: false,
        epTimer: 0,
        epCooldown: 0,
        epPhase: -1,
        power: 0,
      });
    }
    g.push(row);
  }
  return g;
}

export default function App() {
  const [params, setParams] = useState({ ...DEFAULT_PARAMS });
  const [grid, setGrid] = useState(() => initGrid(DEFAULT_PARAMS));
  const [tick, setTick] = useState(0);
  const [running, setRunning] = useState(false);
  const [speed, setSpeed] = useState(120);
  const [sensor, setSensor] = useState(1);
  const [irradiance, setIrradiance] = useState(1000);
  const [epGlobal, setEpGlobal] = useState("IDLE");
  const [epWavePhase, setEpWavePhase] = useState(-1);
  const [totalPower, setTotalPower] = useState(0);
  const [epDraw, setEpDraw] = useState(0);
  const [dustStorm, setDustStorm] = useState(false);
  const [logs, setLogs] = useState([]);
  const [history, setHistory] = useState([]);
  const [stats, setStats] = useState({ energy: 0, epEnergy: 0, cycles: 0 });
  const [sel, setSel] = useState(null);
  const [showParams, setShowParams] = useState(false);

  const timerRef = useRef(null);
  const logsRef = useRef(null);
  const tickRef = useRef(tick);
  tickRef.current = tick;

  const step = useCallback(() => {
    setGrid(prev => {
      const p = params;
      const g = prev.map(row => row.map(c => ({ ...c })));
      let newLogs = [];
      const t = tickRef.current + 1;

      const mult = dustStorm ? 4.0 : 1.0;
      for (let r = 0; r < GRID; r++)
        for (let c = 0; c < GRID; c++)
          g[r][c].dust = Math.min(g[r][c].dust + g[r][c].dustRate * mult, p.maxDust);

      const cDust = g[1][1].dust;
      const transmit = Math.exp(-p.attenuationCoeff * cDust);
      const noise = 1 + (Math.random() - 0.5) * p.sensorNoise * 2;
      const sensorVal = Math.max(0, Math.min(1, transmit * noise));
      const irr = p.cleanIrradiance * sensorVal;
      setSensor(sensorVal);
      setIrradiance(irr);

      let anyActive = false;
      let currentEpDraw = 0;
      let globalState = "IDLE";
      let wavePhase = -1;

      for (let r = 0; r < GRID; r++)
        for (let c = 0; c < GRID; c++) {
          const cell = g[r][c];
          if (cell.epCooldown > 0 && !cell.epActive) cell.epCooldown--;
          if (cell.epActive) {
            anyActive = true;
            cell.epTimer--;
            currentEpDraw += p.epPowerPerCell;
            if (cell.epTimer <= 0) {
              const removed = cell.dust * p.removalEff;
              cell.dust = Math.max(0, cell.dust - removed);
              const dir = OUTWARD[`${r},${c}`];
              if (dir) {
                const nr = r + dir.dr, nc = c + dir.dc;
                const inB = nr >= 0 && nr < GRID && nc >= 0 && nc < GRID;
                if (inB) {
                  g[nr][nc].dust = Math.min(g[nr][nc].dust + removed * p.epTransferRatio, p.maxDust);
                }
              }
              if (r === 0 || r === 2 || c === 0 || c === 2) {
                cell.dust = Math.max(0, cell.dust * (1 - p.epEdgeEject * 0.4));
              }
              cell.epActive = false;
              cell.epCooldown = p.epCooldown;
              cell.epPhase = -1;
            }
          }
        }

      if (!anyActive) {
        const isCritical = sensorVal < p.criticalThreshold;
        const isBelow = sensorVal < p.threshold;
        const allCool = g.flat().every(c => c.epCooldown === 0);
        const canStart = isBelow && (allCool || isCritical);

        if (canStart) {
          g[1][1].epActive = true;
          g[1][1].epTimer = p.epCycleTicks;
          g[1][1].epPhase = 0;
          if (isCritical) g[1][1].epCooldown = 0;

          PHASE_CELLS[1].forEach(([pr, pc]) => {
            g[pr][pc].epActive = true;
            g[pr][pc].epTimer = p.epCycleTicks + p.epPhaseDelay;
            g[pr][pc].epPhase = 1;
            if (isCritical) g[pr][pc].epCooldown = 0;
          });
          PHASE_CELLS[2].forEach(([pr, pc]) => {
            g[pr][pc].epActive = true;
            g[pr][pc].epTimer = p.epCycleTicks + p.epPhaseDelay * 2;
            g[pr][pc].epPhase = 2;
            if (isCritical) g[pr][pc].epCooldown = 0;
          });

          setStats(s => ({ ...s, cycles: s.cycles + 1 }));
          newLogs.push({
            msg: `⚡ EP 웨이브 개시 — 센서 ${(sensorVal * 100).toFixed(1)}%${isCritical ? " [긴급모드: 쿨다운무시]" : ""}`,
            type: isCritical ? "critical" : "warning",
          });
          anyActive = true;
          currentEpDraw = 9 * p.epPowerPerCell;
        }
      }

      if (anyActive) {
        globalState = "ACTIVE";
        const phases = g.flat().filter(c => c.epActive).map(c => c.epPhase);
        wavePhase = Math.min(...phases);
      } else if (g.flat().some(c => c.epCooldown > 0)) {
        globalState = "COOLDOWN";
      }

      setEpGlobal(globalState);
      setEpWavePhase(wavePhase);

      let tPower = 0;
      for (let r = 0; r < GRID; r++)
        for (let c = 0; c < GRID; c++) {
          const cell = g[r][c];
          if (cell.type !== "sensor") {
            const loss = Math.max(0, 1 - p.soilingCoeff * cell.dust);
            cell.power = p.cleanIrradiance * loss * p.cellArea * p.cellEff;
            tPower += cell.power;
          } else cell.power = 0;
        }

      setTotalPower(tPower);
      setEpDraw(currentEpDraw);
      setStats(s => ({
        ...s,
        energy: s.energy + tPower / 6000,
        epEnergy: s.epEnergy + currentEpDraw / 6000,
      }));

      const avgD = g.flat().reduce((s, c) => s + c.dust, 0) / 9;
      setHistory(h => [...h.slice(-250), { t, sensor: sensorVal, power: tPower, avgDust: avgD, ep: globalState === "ACTIVE" }]);

      newLogs.forEach(l => setLogs(prev => [...prev.slice(-60), { ...l, tick: t, time: Date.now() }]));
      return g;
    });
    setTick(t => t + 1);
  }, [params, dustStorm]);

  useEffect(() => {
    if (running) timerRef.current = setInterval(step, speed);
    return () => clearInterval(timerRef.current);
  }, [running, speed, step]);

  useEffect(() => { logsRef.current?.scrollIntoView({ behavior: "smooth" }); }, [logs]);

  const reset = () => {
    setRunning(false);
    setGrid(initGrid(params));
    setTick(0); setSensor(1); setIrradiance(1000);
    setEpGlobal("IDLE"); setEpWavePhase(-1);
    setTotalPower(0); setEpDraw(0);
    setLogs([]); setHistory([]);
    setStats({ energy: 0, epEnergy: 0, cycles: 0 });
    setSel(null);
  };

  const updateParam = (key, val) => setParams(p => ({ ...p, [key]: val }));

  const cellBg = (cell) => {
    const d = cell.dust / params.maxDust;
    if (cell.epActive) {
      const colors = ["#00e5ff", "#00b0ff", "#2979ff"];
      return colors[cell.epPhase] || "#00b0ff";
    }
    if (cell.type === "sensor") return `rgb(${255 - d * 130}, ${210 - d * 140}, ${40 + d * 60})`;
    return `rgb(${15 + d * 130}, ${30 + d * 70}, ${160 - d * 130})`;
  };

  const net = totalPower - epDraw;
  const avgDust = grid.flat().reduce((s, c) => s + c.dust, 0) / 9;
  const realTime = (ticks) => {
    const mins = ticks * 10;
    if (mins < 60) return `${mins}분`;
    return `${Math.floor(mins / 60)}h ${mins % 60}m`;
  };

  const Chart = ({ data, dKey, color, h = 48 }) => {
    const w = 216;
    if (data.length < 3) return <div style={{ height: h, background: "#080c14", borderRadius: 4 }} />;
    const vals = data.map(d => d[dKey]);
    const mn = Math.min(...vals), mx = Math.max(...vals) || 1, rng = mx - mn || 0.001;
    const pts = vals.map((v, i) => `${(i / (vals.length - 1)) * w},${h - 3 - ((v - mn) / rng) * (h - 6)}`).join(" ");
    return (
      <svg width={w} height={h} style={{ display: "block", marginTop: 4 }}>
        {data.map((d, i) => d.ep ? <rect key={i} x={(i / (vals.length - 1)) * w} y={0} width={3} height={h} fill="rgba(0,180,255,0.12)" /> : null)}
        <polyline points={pts} fill="none" stroke={color} strokeWidth="1.5" opacity={0.85} />
      </svg>
    );
  };

  return (
    <div style={{
      minHeight: "100vh", background: "#060a12", color: "#b8c8d8",
      fontFamily: "'SF Mono','Cascadia Code','Fira Code',monospace",
      padding: 14, fontSize: 11, lineHeight: 1.5,
    }}>
      {/* HEADER */}
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", borderBottom: "1px solid #151e2d", paddingBottom: 10, marginBottom: 14 }}>
        <div>
          <h1 style={{ margin: 0, fontSize: 16, fontWeight: 800, color: "#dce8f4", letterSpacing: 0.5 }}>
            ◈ 전기영동 자가세정 태양광 패널
          </h1>
          <div style={{ fontSize: 9, color: "#3e5060", marginTop: 2 }}>
            3×3 구획 · 중앙 광센서 · 3단계 웨이브 EP · 1step ≈ 10min
          </div>
        </div>
        <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <span style={{
            padding: "2px 8px", borderRadius: 3, fontSize: 9, fontWeight: 800,
            background: epGlobal === "ACTIVE" ? "#001a30" : epGlobal === "COOLDOWN" ? "#1a1400" : "#0e1218",
            color: epGlobal === "ACTIVE" ? "#00e5ff" : epGlobal === "COOLDOWN" ? "#f0a030" : "#3a4a5a",
            border: `1px solid ${epGlobal === "ACTIVE" ? "#00b4ff33" : epGlobal === "COOLDOWN" ? "#f0a03033" : "#1a2535"}`,
          }}>
            {epGlobal === "ACTIVE" ? `EP WAVE P${epWavePhase}` : epGlobal}
          </span>
          <span style={{ color: "#2a3a4a", fontSize: 10 }}>t={tick} ({realTime(tick)})</span>
        </div>
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "1fr 250px", gap: 14, alignItems: "start" }}>
        {/* LEFT */}
        <div>
          {/* 3x3 GRID */}
          <div style={{ maxWidth: 380, margin: "0 auto 12px", padding: 14, background: "#0a0f18", borderRadius: 10, border: "1px solid #151e2d" }}>
            <div style={{ display: "grid", gridTemplateColumns: "repeat(3, 1fr)", gap: 5 }}>
              {grid.flat().map((cell, idx) => {
                const r = Math.floor(idx / 3), c = idx % 3;
                const k = `${r},${c}`;
                const dir = OUTWARD[k];
                const selected = sel && sel[0] === r && sel[1] === c;
                const dustPct = cell.dust / params.maxDust * 100;
                return (
                  <div key={k} onClick={() => setSel([r, c])} style={{
                    aspectRatio: "1", borderRadius: 8, position: "relative",
                    background: cellBg(cell), cursor: "pointer",
                    border: selected ? "2px solid #00e5ff" : "2px solid transparent",
                    transition: "background 0.25s", display: "flex", flexDirection: "column",
                    alignItems: "center", justifyContent: "center", overflow: "hidden",
                    boxShadow: cell.epActive ? "0 0 16px rgba(0,180,255,0.3)" : "none",
                  }}>
                    <div style={{ position: "absolute", inset: 0, borderRadius: 6, background: `rgba(110,90,55,${cell.dust / params.maxDust * 0.65})`, pointerEvents: "none", transition: "background 0.3s" }} />
                    {cell.epActive && dir && (
                      <div style={{ position: "absolute", fontSize: 30, zIndex: 3, color: "#fff", textShadow: "0 0 20px #00e5ff, 0 0 40px #00b4ff", animation: "epPulse 0.4s infinite alternate", opacity: 0.9 }}>{dir.arrow}</div>
                    )}
                    <div style={{ position: "relative", zIndex: 2, textAlign: "center" }}>
                      {cell.type === "sensor" ? (
                        <>
                          <div style={{ fontSize: 20 }}>☀</div>
                          <div style={{ fontSize: 8, color: "#fff", fontWeight: 800, letterSpacing: 1 }}>SENSOR</div>
                          <div style={{ fontSize: 14, fontWeight: 800, marginTop: 1, color: sensor >= params.threshold ? "#90ff90" : sensor >= params.criticalThreshold ? "#ffd060" : "#ff5050" }}>
                            {(sensor * 100).toFixed(1)}%
                          </div>
                        </>
                      ) : (
                        <>
                          <div style={{ fontSize: 8, color: "#ffffffaa", fontWeight: 700 }}>[{r},{c}] {cell.type === "edge" ? "E" : "C"}</div>
                          <div style={{ fontSize: 13, color: "#fff", fontWeight: 800 }}>{cell.power.toFixed(2)}W</div>
                          <div style={{ fontSize: 8, color: "#ffffffbb" }}>{dustPct.toFixed(1)}%</div>
                        </>
                      )}
                    </div>
                    {cell.epActive && <div style={{ position: "absolute", top: 3, right: 4, fontSize: 8, color: "#00e5ff", fontWeight: 800, zIndex: 3 }}>P{cell.epPhase}</div>}
                    {cell.epCooldown > 0 && !cell.epActive && (
                      <div style={{ position: "absolute", bottom: 0, left: 0, right: 0, height: 3, background: "#1a1a2e", zIndex: 3 }}>
                        <div style={{ height: "100%", width: `${(1 - cell.epCooldown / params.epCooldown) * 100}%`, background: "#f0a030", transition: "width 0.2s" }} />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <div style={{ marginTop: 10, display: "flex", justifyContent: "center", gap: 12, fontSize: 9, color: "#3e5060" }}>
              {[0, 1, 2].map(ph => (
                <span key={ph} style={{
                  padding: "2px 8px", borderRadius: 3,
                  background: epWavePhase === ph ? "#001a30" : "transparent",
                  color: epWavePhase === ph ? "#00e5ff" : "#3e5060",
                  border: `1px solid ${epWavePhase === ph ? "#00b4ff33" : "transparent"}`,
                }}>P{ph}: {ph === 0 ? "중앙" : ph === 1 ? "십자(4)" : "모서리(4)"}</span>
              ))}
            </div>
          </div>

          {/* CONTROLS */}
          <div style={{ maxWidth: 380, margin: "0 auto 10px", padding: 12, background: "#0a0f18", borderRadius: 8, border: "1px solid #151e2d" }}>
            <div style={{ display: "flex", gap: 5, flexWrap: "wrap", marginBottom: 10 }}>
              <Btn onClick={() => setRunning(!running)} bg={running ? "#7a2020" : "#1a5a30"}>{running ? "⏸ 정지" : "▶ 시작"}</Btn>
              <Btn onClick={step} bg="#1a3050" disabled={running}>⏭ 1스텝</Btn>
              <Btn onClick={reset} bg="#3a2010">↺ 리셋</Btn>
              <Btn onClick={() => setDustStorm(!dustStorm)} bg={dustStorm ? "#7a4a00" : "#2a2010"}>{dustStorm ? "🌪 폭풍중!" : "🌪 먼지폭풍"}</Btn>
              <Btn onClick={() => setShowParams(!showParams)} bg="#101a2a">{showParams ? "⚙ 닫기" : "⚙ 파라미터"}</Btn>
            </div>
            <SliderC label="시뮬 속도" value={speed} min={30} max={500} unit="ms" onChange={v => setSpeed(v)} color="#00b4ff" />
            <SliderC label="EP 임계치" value={params.threshold * 100} min={50} max={98} unit="%" onChange={v => updateParam("threshold", v / 100)} color="#f0a030" />
            <SliderC label="긴급 임계치" value={params.criticalThreshold * 100} min={40} max={90} unit="%" onChange={v => updateParam("criticalThreshold", v / 100)} color="#ff5050" />
          </div>

          {showParams && (
            <div style={{ maxWidth: 380, margin: "0 auto 10px", padding: 12, background: "#0a0f18", borderRadius: 8, border: "1px solid #00b4ff22" }}>
              <div style={{ color: "#00b4ff", fontSize: 10, fontWeight: 700, marginBottom: 8 }}>⚙ 물리 파라미터 조정</div>
              <SliderC label="먼지 축적률" value={params.dustRate * 10000} min={1} max={50} unit="×10⁻⁴" onChange={v => updateParam("dustRate", v / 10000)} color="#d4a574" />
              <SliderC label="EP 제거효율" value={params.removalEff * 100} min={10} max={90} unit="%" onChange={v => updateParam("removalEff", v / 100)} color="#00e5ff" />
              <SliderC label="EP 작동시간" value={params.epCycleTicks} min={2} max={15} unit="step" onChange={v => updateParam("epCycleTicks", v)} color="#00e5ff" />
              <SliderC label="EP 쿨다운" value={params.epCooldown} min={3} max={50} unit="step" onChange={v => updateParam("epCooldown", v)} color="#f0a030" />
              <SliderC label="웨이브 딜레이" value={params.epPhaseDelay} min={1} max={10} unit="step" onChange={v => updateParam("epPhaseDelay", v)} color="#00b4ff" />
              <SliderC label="감쇠계수" value={params.attenuationCoeff * 100} min={5} max={50} unit="×0.01" onChange={v => updateParam("attenuationCoeff", v / 100)} color="#ffd060" />
              <SliderC label="가장자리 배출률" value={params.epEdgeEject * 100} min={30} max={99} unit="%" onChange={v => updateParam("epEdgeEject", v / 100)} color="#44dd66" />
              <SliderC label="인접 전달률" value={params.epTransferRatio * 100} min={10} max={80} unit="%" onChange={v => updateParam("epTransferRatio", v / 100)} color="#d4a574" />
            </div>
          )}

          {sel && (
            <div style={{ maxWidth: 380, margin: "0 auto", padding: 10, background: "#0a0f18", borderRadius: 8, border: "1px solid #00e5ff22", fontSize: 10 }}>
              <div style={{ color: "#00e5ff", fontWeight: 700, marginBottom: 4 }}>셀 [{sel[0]},{sel[1]}] — {grid[sel[0]][sel[1]].type.toUpperCase()}</div>
              <InfoRow l="먼지" v={`${grid[sel[0]][sel[1]].dust.toFixed(4)} g/m² (${(grid[sel[0]][sel[1]].dust / params.maxDust * 100).toFixed(1)}%)`} />
              <InfoRow l="축적률" v={`${grid[sel[0]][sel[1]].dustRate.toFixed(6)} g/m²/step`} />
              <InfoRow l="출력" v={`${grid[sel[0]][sel[1]].power.toFixed(3)} W`} />
              <InfoRow l="EP" v={grid[sel[0]][sel[1]].epActive ? `⚡ P${grid[sel[0]][sel[1]].epPhase} 잔여 ${grid[sel[0]][sel[1]].epTimer}t` : grid[sel[0]][sel[1]].epCooldown > 0 ? `쿨다운 ${grid[sel[0]][sel[1]].epCooldown}t (${realTime(grid[sel[0]][sel[1]].epCooldown)})` : "대기"} />
              <InfoRow l="배출방향" v={OUTWARD[`${sel[0]},${sel[1]}`]?.arrow || "◎ 센서"} />
            </div>
          )}
        </div>

        {/* RIGHT */}
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <PanelBox title="☀ 광센서">
            <div style={{ position: "relative", height: 18, background: "#0e1420", borderRadius: 9, overflow: "hidden" }}>
              <div style={{
                height: "100%", borderRadius: 9, transition: "width 0.2s",
                width: `${sensor * 100}%`,
                background: sensor >= params.threshold ? "linear-gradient(90deg,#1a5a30,#44ee66)" : sensor >= params.criticalThreshold ? "linear-gradient(90deg,#5a4a00,#ffc040)" : "linear-gradient(90deg,#5a1010,#ff4040)",
              }} />
              <div style={{ position: "absolute", left: `${params.threshold * 100}%`, top: 0, bottom: 0, width: 2, background: "#ff404088" }} />
              <div style={{ position: "absolute", left: `${params.criticalThreshold * 100}%`, top: 0, bottom: 0, width: 2, background: "#ff000055", borderLeft: "1px dashed #ff000044" }} />
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, marginTop: 3 }}>
              <span>{irradiance.toFixed(0)} W/m²</span>
              <span style={{ fontWeight: 800, color: sensor >= params.threshold ? "#44ee66" : sensor >= params.criticalThreshold ? "#ffc040" : "#ff4040" }}>
                {(sensor * 100).toFixed(1)}%
              </span>
            </div>
            <Chart data={history} dKey="sensor" color="#44ee66" />
          </PanelBox>

          <PanelBox title="⚡ 발전">
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
              <StatBox label="총 발전" value={`${totalPower.toFixed(2)}W`} color="#44ee66" />
              <StatBox label="EP 소비" value={`${epDraw.toFixed(2)}W`} color="#ff6644" />
              <StatBox label="순 출력" value={`${net.toFixed(2)}W`} color={net >= 0 ? "#44ee66" : "#ff4040"} />
              <StatBox label="먼지손실" value={`${(avgDust * params.soilingCoeff * 100).toFixed(1)}%`} color="#ffc040" />
            </div>
            <Chart data={history} dKey="power" color="#44ee66" />
          </PanelBox>

          <PanelBox title="🌫 먼지">
            <div style={{ fontSize: 14, fontWeight: 800, color: "#d4a574" }}>{avgDust.toFixed(4)} g/m²</div>
            <div style={{ fontSize: 9, color: "#4a5a6a" }}>
              max {Math.max(...grid.flat().map(c => c.dust)).toFixed(4)} · min {Math.min(...grid.flat().map(c => c.dust)).toFixed(4)}
            </div>
            <Chart data={history} dKey="avgDust" color="#d4a574" />
          </PanelBox>

          <PanelBox title="📊 통계">
            <InfoRow l="누적 발전" v={`${stats.energy.toFixed(3)} Wh`} />
            <InfoRow l="EP 소비" v={`${stats.epEnergy.toFixed(3)} Wh`} />
            <InfoRow l="세정 횟수" v={`${stats.cycles}회`} />
            <InfoRow l="EP 전력비" v={`${stats.energy > 0 ? (stats.epEnergy / stats.energy * 100).toFixed(1) : "0"}%`} />
            <InfoRow l="운영시간" v={realTime(tick)} />
          </PanelBox>

          <PanelBox title="📋 로그">
            <div style={{ maxHeight: 110, overflow: "auto" }}>
              {logs.length === 0 ? (
                <div style={{ color: "#2a3a4a", fontStyle: "italic", fontSize: 9 }}>대기 중...</div>
              ) : logs.slice(-25).map((l, i) => (
                <div key={i} style={{
                  fontSize: 9, marginBottom: 2,
                  color: l.type === "critical" ? "#ff5050" : l.type === "warning" ? "#ffc040" : "#4a6a5a",
                  borderLeft: `2px solid ${l.type === "critical" ? "#ff505044" : l.type === "warning" ? "#ffc04044" : "#1a2a3a"}`,
                  paddingLeft: 5,
                }}>
                  <span style={{ color: "#2a3a4a" }}>[{realTime(l.tick)}]</span> {l.msg}
                </div>
              ))}
              <div ref={logsRef} />
            </div>
          </PanelBox>

          <div style={{ padding: "7px 10px", background: "#0a0f18", borderRadius: 6, border: "1px solid #151e2d", fontSize: 8, color: "#2a3a4a", lineHeight: 1.6 }}>
            <span style={{ color: "#3e5060" }}>작동</span> 센서&lt;{(params.threshold*100).toFixed(0)}% → P0 중앙 → P1 십자 → P2 모서리 → 외부배출<br/>
            <span style={{ color: "#ff5050" }}>긴급</span> 센서&lt;{(params.criticalThreshold*100).toFixed(0)}% → 쿨다운 무시 즉시 전체세정
          </div>
        </div>
      </div>

      <style>{`
        @keyframes epPulse { from{opacity:.5;transform:scale(.85)} to{opacity:1;transform:scale(1.15)} }
        input[type="range"]{height:3px}
        ::-webkit-scrollbar{width:3px}
        ::-webkit-scrollbar-track{background:#060a12}
        ::-webkit-scrollbar-thumb{background:#1a2a3a;border-radius:2px}
      `}</style>
    </div>
  );
}

function PanelBox({ title, children }) {
  return (
    <div style={{ padding: "10px 12px", background: "#0a0f18", borderRadius: 8, border: "1px solid #151e2d" }}>
      <div style={{ fontSize: 10, color: "#4a5a6a", marginBottom: 5, fontWeight: 600 }}>{title}</div>
      {children}
    </div>
  );
}
function Btn({ children, onClick, bg, disabled }) {
  return <button onClick={onClick} disabled={disabled} style={{ padding: "5px 12px", background: bg, color: "#d0dce8", border: "1px solid #ffffff10", borderRadius: 4, fontSize: 10, fontWeight: 700, cursor: disabled ? "default" : "pointer", fontFamily: "inherit", opacity: disabled ? 0.4 : 1 }}>{children}</button>;
}
function SliderC({ label, value, min, max, unit, onChange, color }) {
  return (
    <div style={{ marginBottom: 6 }}>
      <div style={{ display: "flex", justifyContent: "space-between", fontSize: 9, color: "#4a5a6a" }}>
        <span>{label}</span><span style={{ color }}>{Math.round(value)}{unit}</span>
      </div>
      <input type="range" min={min} max={max} value={value} onChange={e => onChange(+e.target.value)} style={{ width: "100%", accentColor: color }} />
    </div>
  );
}
function StatBox({ label, value, color }) {
  return <div><div style={{ fontSize: 8, color: "#4a5a6a" }}>{label}</div><div style={{ fontSize: 13, fontWeight: 800, color }}>{value}</div></div>;
}
function InfoRow({ l, v }) {
  return <div style={{ display: "flex", justifyContent: "space-between", fontSize: 10, marginBottom: 2 }}><span style={{ color: "#4a5a6a" }}>{l}</span><span>{v}</span></div>;
}

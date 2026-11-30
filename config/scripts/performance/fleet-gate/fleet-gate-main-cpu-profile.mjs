// Scratch rig (never a PR): main-thread CPU profile + event-loop utilization per measured window.
import fs from 'node:fs'
import path from 'node:path'

export const PROFILE_DIR = process.env.FG_CPU_PROF_DIR ?? null

/** Serialized into main; starts the in-process V8 profiler on main's own thread. */
function startInMain(intervalUs) {
  const inspector = process.getBuiltinModule('node:inspector')
  const { performance } = process.getBuiltinModule('node:perf_hooks')
  const fs = process.getBuiltinModule('node:fs')
  const g = globalThis
  if (g.__fgProf) {
    return 'busy'
  }
  const readPssKb = (pid) => {
    try {
      const text = fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8')
      const m = /^Pss:\s+(\d+)\s+kB/m.exec(text)
      return m ? Number(m[1]) : 0
    } catch {
      return 0
    }
  }
  const readCpuTicks = (pid) => {
    try {
      const text = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
      const rparen = text.lastIndexOf(')')
      if (rparen === -1) return 0
      const fields = text.slice(rparen + 2).trim().split(/\s+/)
      return (Number(fields[11]) || 0) + (Number(fields[12]) || 0)
    } catch {
      return 0
    }
  }
  const sampleProcessTree = () => {
    const metrics = typeof g.__fgGetAppMetrics === 'function' ? g.__fgGetAppMetrics() : []
    const byPid = new Map()
    for (const m of metrics) {
      if (m && typeof m.pid === 'number') {
        byPid.set(m.pid, String(m.type || 'Other'))
      }
    }
    if (!byPid.has(process.pid)) {
      byPid.set(process.pid, 'Browser')
    }
    let totalKb = 0
    const byTypeKb = {}
    const cpuTicks = {}
    for (const [pid, type] of byPid.entries()) {
      const pssKb = readPssKb(pid)
      totalKb += pssKb
      byTypeKb[type] = (byTypeKb[type] ?? 0) + pssKb
      if (type === 'Browser' || type === 'Tab') {
        cpuTicks[`${type}:${pid}`] = readCpuTicks(pid)
      }
    }
    return { totalMb: totalKb / 1024, byTypeMb: Object.fromEntries(Object.entries(byTypeKb).map(([k, v]) => [k, v / 1024])), cpuTicks }
  }
  const session = new inspector.Session()
  session.connect()
  const post = (method, params) =>
    new Promise((resolve, reject) =>
      session.post(method, params ?? {}, (error, result) => (error ? reject(error) : resolve(result)))
    )
  const longBlocks = []
  let expected = performance.now() + 20
  const ticker = setInterval(() => {
    const now = performance.now()
    const late = now - expected
    expected = now + 20
    if (late > 50) {
      longBlocks.push({ atMs: Math.round(now), lateMs: Math.round(late) })
    }
  }, 20)
  const pssSamples = []
  const startTree = sampleProcessTree()
  pssSamples.push(startTree)
  const pssTicker = setInterval(() => {
    pssSamples.push(sampleProcessTree())
  }, 5000)
  g.__fgProf = {
    session,
    post,
    elu: performance.eventLoopUtilization(),
    t0: Date.now(),
    ticker,
    pssTicker,
    longBlocks,
    pssSamples,
    startCpuTicks: startTree.cpuTicks,
    sampleProcessTree
  }
  return post('Profiler.enable')
    .then(() => post('Profiler.setSamplingInterval', { interval: intervalUs }))
    .then(() => post('Profiler.start'))
    .then(() => 'started')
}

function stopInMain(file) {
  const fs = process.getBuiltinModule('node:fs')
  const { performance } = process.getBuiltinModule('node:perf_hooks')
  const p = globalThis.__fgProf
  if (!p) {
    return null
  }
  const elu = performance.eventLoopUtilization(p.elu)
  clearInterval(p.ticker)
  clearInterval(p.pssTicker)
  const endTree = p.sampleProcessTree()
  p.pssSamples.push(endTree)
  const median = (arr) => {
    if (!arr.length) return 0
    const s = [...arr].sort((a, b) => a - b)
    const mid = s.length / 2
    return Number.isInteger(mid) ? (s[mid - 1] + s[mid]) / 2 : s[Math.floor(mid)]
  }
  const round1 = (v) => Math.round(v * 10) / 10
  const totals = p.pssSamples.map((s) => s.totalMb)
  const types = new Set(p.pssSamples.flatMap((s) => Object.keys(s.byTypeMb)))
  const pssByTypeMedianMb = {}
  for (const t of types) {
    pssByTypeMedianMb[t] = round1(median(p.pssSamples.map((s) => s.byTypeMb[t] ?? 0)))
  }
  let mainCpuTicks = 0
  let rendererCpuTicks = 0
  for (const [key, endVal] of Object.entries(endTree.cpuTicks)) {
    const startVal = p.startCpuTicks[key] ?? 0
    const delta = Math.max(0, endVal - startVal)
    if (key.startsWith('Browser:')) mainCpuTicks += delta
    else if (key.startsWith('Tab:')) rendererCpuTicks += delta
  }
  const wallMs = Date.now() - p.t0
  const mainCpuMs = mainCpuTicks * 10
  const rendererCpuMs = rendererCpuTicks * 10
  const totalMainRendererCpuMs = mainCpuMs + rendererCpuMs
  return p.post('Profiler.stop').then(({ profile }) => {
    fs.writeFileSync(file, JSON.stringify(profile))
    p.session.disconnect()
    globalThis.__fgProf = null
    const blocks = [...p.longBlocks].sort((a, b) => b.lateMs - a.lateMs)
    return {
      wallMs,
      eluUtilization: elu.utilization,
      activeMs: Math.round(elu.active),
      idleMs: Math.round(elu.idle),
      mainCpuMs,
      rendererCpuMs,
      totalMainRendererCpuMs,
      mainRendererCpuPct: wallMs > 0 ? round1((totalMainRendererCpuMs / wallMs) * 100) : 0,
      pssMedianMb: round1(median(totals)),
      pssMaxMb: round1(Math.max(...totals)),
      pssByTypeMedianMb,
      blocksOver50: blocks.length,
      blocksOver100: blocks.filter((b) => b.lateMs > 100).length,
      blocksOver500: blocks.filter((b) => b.lateMs > 500).length,
      topBlocks: blocks.slice(0, 15),
      bytes: fs.statSync(file).size
    }
  })
}

export async function stopMainProfile(app, label) {
  if (!PROFILE_DIR) {
    return null
  }
  fs.mkdirSync(PROFILE_DIR, { recursive: true })
  const file = path.join(PROFILE_DIR, `${label}-${Date.now()}.cpuprofile`)
  const stats = await app.evaluate(
    (_electron, { src, f }) => new Function(`return (${src})(${JSON.stringify(f)})`)(),
    { src: stopInMain.toString(), f: file }
  )
  const summary = { label, file, ...stats }
  fs.appendFileSync(path.join(PROFILE_DIR, 'windows.jsonl'), `${JSON.stringify(summary)}\n`)
  console.log(`[main-prof] ${label}: ${JSON.stringify({ ...summary, topBlocks: stats?.topBlocks?.slice(0, 5) })}`)
  return summary
}

/** Always the source-string path: Playwright's evaluate serializes only the arrow, not module-scope helpers. */
export async function startMainProfile(app, intervalUs = 500) {
  if (!PROFILE_DIR) {
    return null
  }
  return app.evaluate(
    (electron, { src, us }) => {
      globalThis.__fgGetAppMetrics = () => electron.app.getAppMetrics()
      return new Function(`return (${src})(${us})`)()
    },
    { src: startInMain.toString(), us: intervalUs }
  )
}

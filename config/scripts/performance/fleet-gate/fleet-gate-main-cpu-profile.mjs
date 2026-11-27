// Scratch rig (never a PR): main-thread CPU profile + event-loop utilization per measured window.
import fs from 'node:fs'
import path from 'node:path'

export const PROFILE_DIR = process.env.FG_CPU_PROF_DIR ?? null

/** Serialized into main; starts the in-process V8 profiler on main's own thread. */
function startInMain(intervalUs) {
  const inspector = process.getBuiltinModule('node:inspector')
  const { performance } = process.getBuiltinModule('node:perf_hooks')
  const g = globalThis
  if (g.__fgProf) {
    return 'busy'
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
  g.__fgProf = { session, post, elu: performance.eventLoopUtilization(), t0: Date.now(), ticker, longBlocks }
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
  return p.post('Profiler.stop').then(({ profile }) => {
    fs.writeFileSync(file, JSON.stringify(profile))
    p.session.disconnect()
    globalThis.__fgProf = null
    const blocks = [...p.longBlocks].sort((a, b) => b.lateMs - a.lateMs)
    return {
      wallMs: Date.now() - p.t0,
      eluUtilization: elu.utilization,
      activeMs: Math.round(elu.active),
      idleMs: Math.round(elu.idle),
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
    (_electron, { src, us }) => new Function(`return (${src})(${us})`)(),
    { src: startInMain.toString(), us: intervalUs }
  )
}

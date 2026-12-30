// LAB ONLY. node diag.mjs <starts> <out.jsonl>: does the end mark of fast output arrive, and in which kind of frame?
// Diagnosis of job `linux 4` of run 52651679342. No number from here counts for RULE.md.
import { appendFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { monitorEventLoopDelay, performance, PerformanceObserver } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import { connect } from './client-diag.mjs'
import { killAll, LAB, layOut, serverOf, startServe } from './common.mjs'

const [starts, OUT] = process.argv.slice(2)
const ARMS = ['off', 'same', 'on']
// With DIAG_ORDER this process makes one start in that order and only the first 10 MB, so the client is new each time too.
const ORDER = process.env.DIAG_ORDER?.split(',')
const loop = monitorEventLoopDelay({ resolution: 1 })
loop.enable()
let gcs = []
new PerformanceObserver((list) => gcs.push(...list.getEntries().map((e) => e.duration))).observe({
  entryTypes: ['gc']
})
const work = join(LAB, 'diag')
rmSync(work, { recursive: true, force: true })
const builds = {}
for (const arm of ARMS) {
  builds[arm] = layOut(
    join(LAB, 'released'),
    join(LAB, arm === 'on' ? 'js-on' : 'js-off'),
    join(work, arm)
  )
}
const put = (row) => appendFileSync(OUT, `${JSON.stringify(row)}\n`)
const state = (pid) => {
  try {
    const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')
    return { state: f[0], cpuMs: (+f[11] + +f[12]) * 10 }
  } catch (error) {
    return { gone: String(error) }
  }
}

let mark = 0
async function output(x, mb) {
  const id = `Q${++mark}Z`
  const t = x.t1
  Object.assign(t, { frames: {}, reasons: [], errors: [], bytes: 0 })
  let where = null
  t.onImage = (image) => {
    if (image.includes(id)) {
      where ??= 'image'
    }
  }
  loop.reset()
  gcs = []
  const t0 = performance.now()
  const inOutput = t.until(id, 60_000).then(
    () => (where ??= 'output'),
    () => {}
  )
  if (process.env.DIAG_PAUSE) {
    // Holds this client still past the middle of the text, as a busy machine would.
    t.pauseAt = 6e6
    t.pauseMs = +process.env.DIAG_PAUSE
  }
  t.run('out.js', mb, mark)
  while (!where && performance.now() - t0 < 60_000) {
    await sleep(20)
  }
  const row = {
    mb,
    where,
    ms: Math.round(performance.now() - t0),
    bytes: t.bytes,
    frames: t.frames,
    reasons: t.reasons,
    errors: t.errors,
    clientPauseMs: Math.round(loop.max / 1e6),
    clientGcMs: Math.round(Math.max(0, ...gcs))
  }
  if (where !== 'output') {
    // What the server is doing, what the last frame was, and what is on its screen now.
    const before = state(x.pid)
    const silentMs = Math.round(performance.now() - t.lastOutput)
    await sleep(5000)
    const after = state(x.pid)
    t.image = ''
    t.ask()
    await sleep(3000)
    Object.assign(row, {
      silentMs,
      laterMark: where,
      before,
      after,
      connectionClosed: x.link.closed(),
      screenHasMark: t.image.includes(id),
      screenTail: t.image.slice(-200),
      log: x.log().slice(-600)
    })
  }
  t.onImage = null
  if (!where) {
    await inOutput
  }
  return row
}

for (let r = 0; r < +starts; r++) {
  const order = ORDER ?? (r % 2 ? ARMS.toReversed() : ARMS)
  const S = {}
  for (const arm of order) {
    // A new profile each time, so no compile cache, as in the warm-up round that failed.
    const data = join(work, `data-${r}-${arm}`)
    mkdirSync(data, { recursive: true })
    const { ready, log } = await startServe(builds[arm], data)
    S[arm] = { data, ready, log, pid: serverOf(builds[arm]).pid }
  }
  await sleep(5000)
  for (const mb of ORDER ? [10] : [10, 100, 100]) {
    for (const arm of order) {
      const x = S[arm]
      if (!x.link) {
        x.link = await connect(x.ready, x.data)
        x.t1 = await x.link.terminal()
        x.t2 = await x.link.terminal()
      }
      put({ r, arm, place: order.indexOf(arm), ...(await output(x, mb)) })
    }
  }
  for (const arm of order) {
    S[arm].link.close()
  }
  killAll(`${work}/`)
  await sleep(1500)
  for (const arm of order) {
    rmSync(S[arm].data, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
  }
  put({ r, done: true })
}
process.exit(0)

// LAB ONLY. node slow.mjs <slow|viewers> <off,same,on> <rounds> <out.jsonl> <job number>   see next/RULE.md
import { appendFileSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  FLAG,
  killAll,
  LAB,
  layOut,
  memory,
  processes,
  serverOf,
  startServe,
  WINDOWS
} from './common.mjs'
import { connect, openLink } from './client.mjs'

const [kind, armList, roundsText, OUT, jobNumber] = process.argv.slice(2)
const ARMS = armList.split(',')
const MB = 1e6
const put = (row) =>
  appendFileSync(OUT, `${JSON.stringify({ job: process.env.JOB_N ?? '0', ...row })}\n`)
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}
const ORDERS =
  ARMS.length === 3
    ? [
        [0, 1, 2],
        [1, 0, 2],
        [1, 2, 0],
        [2, 1, 0],
        [2, 0, 1],
        [0, 2, 1]
      ]
    : [
        [0, 1],
        [1, 0]
      ]
const orderOf = (n) => ORDERS[(n + 6 * ORDERS.length) % ORDERS.length].map((i) => ARMS[i])
const CELLS = [1, 6].flatMap((rate) =>
  [50, 1000].flatMap((rtt) => ['full', 'steady'].map((load) => ({ rate, rtt, load })))
)
const VIEWERS = 3
const TERMINALS = 50
const CACHE = 'orcad-compile-cache'
const work = join(LAB, 'run')
rmSync(work, { recursive: true, force: true })
const builds = {}
for (const arm of ARMS) {
  builds[arm] = layOut(
    join(LAB, 'released'),
    join(LAB, arm === 'on' ? 'js-on' : 'js-off'),
    join(work, arm)
  )
}
let marks = 0

async function up(arm, r) {
  const data = join(work, `data-${r}-${arm}`)
  mkdirSync(data, { recursive: true })
  const saved = join(work, `cache-${arm}`)
  if (existsSync(saved)) {
    cpSync(saved, join(data, CACHE), { recursive: true })
  }
  const started = await startServe(builds[arm], data)
  const server = serverOf(builds[arm])
  if (server.command.includes(FLAG) !== (arm === 'on')) {
    throw new Error(`${arm} has the wrong flags: ${server.command}`)
  }
  return { arm, data, saved, pid: server.pid, ready: started.ready, log: started.log }
}
async function down(x) {
  if (WINDOWS) {
    writeFileSync(join(builds[x.arm].slot, '.orcad-stop-request'), '')
  } else {
    process.kill(x.pid, 'SIGTERM')
  }
  for (let i = 0; i < 120 && alive(x.pid); i++) {
    await sleep(500)
  }
  if (!existsSync(x.saved) && existsSync(join(x.data, CACHE))) {
    cpSync(join(x.data, CACHE), x.saved, { recursive: true })
  }
  rmSync(join(builds[x.arm].slot, '.orcad-stop-request'), { force: true })
  killAll(`${builds[x.arm].root}/`)
  await sleep(1000)
  rmSync(x.data, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
}
const quiet = async (t, ms = 1500, limit = 60_000) => {
  for (const end = performance.now() + limit; performance.now() < end;) {
    if (performance.now() - (t.lastOutput ?? 0) > ms) {
      return
    }
    await sleep(100)
  }
  throw new Error('the terminal did not settle')
}

/** A flood over a slow link: how old the newest line is, how long a key and a Ctrl+C take. */
async function cell(x, { rate, rtt, load }) {
  await x.wire.set({ rate: rate * MB, rtt })
  const mark = ++marks
  Object.assign(x.t1, { stamps: true, newest: 0, tail: '' })
  x.t1.count()
  x.t1.run('stamp.js', load === 'full' ? 0 : 1.5 * rate * MB, mark)
  await sleep(4000)
  const ages = []
  const pressed = []
  const keys = []
  x.t2.on = (p) => {
    const now = performance.now()
    // The echo's own control sequences hold letters too.
    // oxlint-disable-next-line no-control-regex
    for (const c of Buffer.from(p)
      .toString('latin1')
      .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '')) {
      if (pressed.length > 0 && pressed[0][0] === c) {
        keys.push(now - pressed.shift()[1])
      }
    }
  }
  const from = performance.now()
  for (let i = 0; i < 120; i++) {
    if (i % 3 === 0) {
      const key = String.fromCharCode(97 + ((i / 3) % 26))
      pressed.push([key, performance.now()])
      x.t2.type(key)
    }
    ages.push(x.t1.newest ? Date.now() - x.t1.newest : null)
    await sleep(Math.max(0, from + (i + 1) * 100 - performance.now()))
  }
  const t0 = performance.now()
  const done = x.t1.until(`Q${mark}Z`, 120_000, true)
  x.t1.type('\x03')
  const ctrlc = (await done) - t0
  const seen = structuredClone(x.t1.seen)
  for (let i = 0; i < 100 && pressed.length > 0; i++) {
    await sleep(100)
  }
  x.t2.on = null
  x.t1.stamps = false
  await quiet(x.t1)
  return {
    rate,
    rtt,
    load,
    ages,
    keys,
    unanswered: pressed.length,
    ctrlc,
    where: x.t1.where,
    drops: seen.reasons.length,
    bytes: seen.bytes
  }
}

async function slowRound(r) {
  const order = orderOf(r + +jobNumber)
  const S = {}
  for (const arm of order) {
    const x = (S[arm] = await up(arm, r))
    x.wire = await openLink(x.ready)
    x.link = await connect(x.ready, x.data, x.wire.port)
    x.t1 = await x.link.terminal()
    x.t2 = await x.link.terminal()
    const mark = ++marks
    x.t1.count()
    const done = x.t1.until(`Q${mark}Z`, 120_000, true)
    x.t1.run('out.js', 20, mark)
    await done
    const ready = x.t2.until('R0Y')
    x.t2.run('echo.js', 0)
    await ready
  }
  const cells = CELLS.map((_, i) => CELLS[(i * 3 + r + 1 + +jobNumber) % CELLS.length])
  for (const [i, c] of (r < 0 ? cells.slice(0, 1) : cells).entries()) {
    for (const arm of orderOf(i + r + +jobNumber)) {
      put({ r, op: 'cell', arm, ...(await cell(S[arm], c)) })
    }
  }
  for (const arm of order) {
    const x = S[arm]
    x.link.close()
    x.wire.end()
    await down(x)
  }
}

/** Every terminal prints while all viewers stand still; one build at a time. */
async function viewersRound(r) {
  for (const arm of orderOf(r + +jobNumber)) {
    const x = await up(arm, r)
    const wires = []
    for (let v = 0; v < VIEWERS; v++) {
      const wire = await openLink(x.ready)
      wires.push({ wire, link: await connect(x.ready, x.data, wire.port), terminals: [] })
    }
    for (let i = 0; i < TERMINALS; i += 5) {
      const some = await Promise.all(
        Array.from({ length: 5 }, () => wires[0].link.terminal(null, WINDOWS ? 'cmd.exe' : null))
      )
      wires[0].terminals.push(...some)
      for (const w of wires.slice(1)) {
        w.terminals.push(...(await Promise.all(some.map((t) => w.link.terminal(t.terminal)))))
      }
    }
    const all = wires.flatMap((w) => w.terminals)
    const flood = async (mb, stallMs) => {
      const mark = ++marks
      const done = all.map((t) => (t.count(), t.until(`Q${mark}Z`, 300_000, true)))
      const start = performance.now()
      wires[0].terminals.forEach((t) => t.run('out.js', mb, mark))
      if (stallMs) {
        await sleep(300)
        await Promise.all(wires.map((w) => w.wire.set({ hold: true })))
        await sleep(stallMs)
        await Promise.all(wires.map((w) => w.wire.set({ hold: false })))
      }
      await Promise.all(done)
      return performance.now() - start
    }
    await flood(1, 0)
    const before = memory(x.pid)
    const ms = await flood(10, 10_000)
    const dropped = all.filter((t) => t.dropped()).length
    const after = memory(x.pid)
    await sleep(120_000)
    put({
      r,
      op: 'viewers',
      arm,
      before,
      after,
      settled: memory(x.pid),
      ms,
      dropped,
      of: all.length,
      closed: wires.some((w) => w.link.closed())
    })
    for (const w of wires) {
      w.link.close()
      w.wire.end()
    }
    await down(x)
  }
}

// Round -1 fills the compile caches and is not counted.
for (let r = -1; r < +roundsText; r++) {
  await (kind === 'viewers' ? viewersRound : slowRound)(r)
  put({ r, op: 'done', left: processes().filter((p) => p.command.includes('orcad.js')).length })
}
process.exit(0)

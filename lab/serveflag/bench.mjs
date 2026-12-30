// LAB ONLY. node bench.mjs <serve|ssh> <off,same,on> <rounds> <out.jsonl> <job number> [dry]   see RULE.md
import { execFileSync } from 'node:child_process'
import {
  appendFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  FLAG,
  killAll,
  LAB,
  layOut,
  MAC,
  processes,
  serverOf,
  startServe,
  startSsh,
  WINDOWS
} from './common.mjs'
import { connect } from './client.mjs'

const [kind, armList, roundsText, OUT, jobNumber, extra] = process.argv.slice(2)
const dry = extra === 'dry'
const probing = extra === 'probe'
const ARMS = armList.split(',')
const MB = 100
const EDGE_BLOCKS = 40
const EDGE_STEP_MS = 10
const put = (row) => {
  appendFileSync(OUT, `${JSON.stringify({ job: process.env.JOB_N ?? '0', ...row })}\n`)
}

const powershell = (script) =>
  execFileSync('powershell', ['-NoProfile', '-Command', script], { encoding: 'utf8' }).trim()

/** MB of the server; `peak` since its start. */
function memory(pid) {
  if (WINDOWS) {
    const [priv, peak, ws, peakWs] = powershell(
      `$p=Get-Process -Id ${pid}; "$($p.PrivateMemorySize64) $($p.PeakPagedMemorySize64) $($p.WorkingSet64) $($p.PeakWorkingSet64)"`
    )
      .split(' ')
      .map((x) => +x / 2 ** 20)
    return { now: priv, peak, ws, peakWs }
  }
  if (MAC) {
    const text = execFileSync('sudo', ['/usr/bin/footprint', '-f', 'bytes', '-p', String(pid)], {
      encoding: 'utf8'
    })
    const read = (name) => +new RegExp(`${name}:\\s+(\\d+)`).exec(text)[1] / 2 ** 20
    return { now: read('phys_footprint'), peak: read('phys_footprint_peak') }
  }
  const rollup = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8')
  const status = readFileSync(`/proc/${pid}/status`, 'utf8')
  const read = (text, name) => +new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text)[1] / 1024
  return { now: read(rollup, 'Pss'), peak: read(status, 'VmHWM'), rss: read(status, 'VmRSS') }
}

/** Processor time in ms. */
function cpu(pid) {
  if (WINDOWS) {
    return +powershell(`(Get-Process -Id ${pid}).TotalProcessorTime.TotalMilliseconds`)
  }
  if (MAC) {
    const parts = execFileSync('/bin/ps', ['-o', 'time=', '-p', String(pid)], { encoding: 'utf8' })
      .trim()
      .split(':')
    return 1000 * parts.reduce((sum, part) => 60 * sum + +part, 0)
  }
  const f = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')
  return (+f[11] + +f[12]) * 10
}

let marks = 0
async function output(x, mb) {
  const mark = ++marks
  x.t1.count()
  const done = endMark(x, x.t1, `Q${mark}Z`)
  const c0 = cpu(x.pid)
  const t0 = performance.now()
  x.t1.run('out.js', mb, mark)
  const ms = (await done) - t0
  await sleep(300)
  return { mb, ms, cpu: cpu(x.pid) - c0, ...seen(x.t1) }
}

const seen = (t) => structuredClone({ dropped: t.dropped(), where: t.where, ...t.seen })

/** Waits for text or an image with the mark. If neither comes, records what the server is doing. */
async function endMark(x, t, mark, ms) {
  try {
    return await t.until(mark, ms, true)
  } catch (error) {
    const silentMs = Math.round(performance.now() - t.lastOutput)
    const row = { op: 'timeout', arm: x.arm, mark, error: error.message, silentMs, ...seen(t) }
    try {
      const before = cpu(x.pid)
      await sleep(5000)
      Object.assign(row, { cpuIn5s: cpu(x.pid) - before, memory: memory(x.pid) })
      row.process = processes().find((p) => p.pid === x.pid) ?? 'gone'
      if (!WINDOWS) {
        row.state = execFileSync('ps', ['-o', 'state=,time=', '-p', String(x.pid)], {
          encoding: 'utf8'
        })
      }
      t.image = ''
      t.ask()
      await sleep(3000)
      row.screenHasMark = t.image.includes(mark)
      row.screenTail = t.image.slice(-300)
    } catch (e) {
      row.stateError = String(e)
    }
    row.connectionClosed = x.link.closed()
    row.log = x.log().slice(-3000)
    put(row)
    throw error
  }
}

/** 10 MB while the client stands still for `ms` at 6 MB: does the server drop text? */
async function paused(x, ms) {
  x.t1.pause = { at: 6e6, ms }
  const row = await output(x, 10)
  x.t1.pause = null
  return row
}

async function delay(x, keys, data) {
  const flood = ++marks
  const echo = ++marks
  const stop = join(data, `stop-${flood}`)
  let ready = x.t2.until(`R${echo}Y`)
  x.t2.run('echo.js', echo)
  await ready
  x.t1.count()
  const flooded = endMark(x, x.t1, `Q${flood}Z`)
  x.t1.run('flood.js', stop, flood)
  await sleep(1500)
  const all = []
  for (let i = 0; i < keys; i++) {
    const key = String.fromCharCode(97 + (i % 26))
    const back = x.t2.until(key, 20_000)
    const t0 = performance.now()
    x.t2.type(key)
    all.push(+((await back) - t0).toFixed(3))
    await sleep(15 + Math.random() * 10)
  }
  writeFileSync(stop, '')
  await flooded
  ready = x.t2.until(`Q${echo}Z`)
  x.t2.type('\x04')
  await ready
  return { all, ...seen(x.t1) }
}

const source = join(LAB, 'released')
const work = join(LAB, 'run')
const builds = {}
rmSync(work, { recursive: true, force: true })
for (const arm of ARMS) {
  builds[arm] = layOut(source, join(LAB, arm === 'on' ? 'js-on' : 'js-off'), join(work, arm))
}
put({ op: 'job', kind, cpu: cpus()[0].model, cores: cpus().length, node: process.version })

// `orca serve` keeps its compile cache in the profile, an SSH server in its slot; a used server has one.
const CACHE = 'orcad-compile-cache'
const cacheMb = (...dirs) =>
  dirs
    .filter((dir) => existsSync(dir))
    .flatMap((dir) => readdirSync(dir, { recursive: true, withFileTypes: true }))
    .filter((e) => e.isFile())
    .reduce((sum, e) => sum + statSync(join(e.parentPath, e.name)).size / 2 ** 20, 0)
const alive = (pid) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

// Every order equally often, so each build is first, second and third equally often.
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
let edgeMs = 190
// Round -1 fills the compile caches and is not counted.
for (let r = -1; r < +roundsText; r++) {
  const S = {}
  const order = orderOf(r + +jobNumber)
  for (const arm of order) {
    const data = join(work, `data-${r}-${arm}`)
    mkdirSync(data, { recursive: true })
    const saved = join(work, `cache-${arm}`)
    if (existsSync(saved)) {
      cpSync(saved, join(data, CACHE), { recursive: true })
    }
    const cache = cacheMb(saved, join(builds[arm].slot, '.orcad-compile-cache'))
    if (r >= 0 && cache < 1) {
      throw new Error(`${arm} has no saved compile cache`)
    }
    const started = await (kind === 'ssh' ? startSsh : startServe)(builds[arm], data)
    const server = serverOf(builds[arm])
    if (server.command.includes(FLAG) !== (arm === 'on')) {
      throw new Error(`${arm} has the wrong flags: ${server.command}`)
    }
    S[arm] = {
      arm,
      data,
      pid: server.pid,
      cli: started.cli,
      ready: started.ready,
      log: started.log
    }
    put({ r, op: 'up', arm, cache, command: server.command.slice(0, 400) })
  }
  await sleep(r < 0 ? 5000 : 45_000)
  for (const arm of order) {
    put({ r, op: 'idle0', arm, ...memory(S[arm].pid) })
  }
  for (const arm of order) {
    const x = S[arm]
    x.link = await connect(x.ready, x.data)
    x.t1 = await x.link.terminal()
    x.t2 = await x.link.terminal()
    put({ r, op: 'first', arm, ...(await output(x, 10)) })
  }
  for (let turn = 0; turn < (r < 0 ? 1 : 3); turn++) {
    for (const arm of order) {
      put({ r, op: 'output', arm, turn, ...(await output(S[arm], MB)) })
    }
  }
  for (const arm of order) {
    put({ r, op: 'delay', arm, ...(await delay(S[arm], r < 0 ? 20 : 200, S[arm].data)) })
  }
  if (r >= 0) {
    // Eight more terminals, each with a full scrollback.
    for (const arm of order) {
      for (let i = 0; i < 8; i++) {
        const t = await S[arm].link.terminal()
        const mark = ++marks
        t.count()
        const done = endMark(S[arm], t, `Q${mark}Z`)
        t.run('out.js', 1, mark)
        await done
        put({ r, op: 'fill', arm, ...seen(t) })
      }
    }
    // Glibc gets freed memory back only after some idle minutes, and not at the same moment in each server.
    await sleep(240_000)
    for (const arm of order) {
      put({ r, op: 'idle1', arm, ...memory(S[arm].pid) })
    }
  }
  if (dry && r < 0) {
    // The two things the first version could not see: a mark in an image, and why a wait ran out.
    for (const arm of order) {
      const row = await paused(S[arm], 1000)
      put({ r, op: 'forced', arm, ...row })
      if (!row.dropped || row.where !== 'image') {
        throw new Error(`forced drop not seen: ${JSON.stringify(row)}`)
      }
    }
    S[order[0]].t1.count()
    await endMark(S[order[0]], S[order[0]].t1, 'NEVERSENT', 3000).catch(() => {})
  }
  // Last, so that nothing above changes. All builds get the same pause; the first build alone moves it, to where it drops half the time.
  for (let block = 0; block < EDGE_BLOCKS; block++) {
    let moved = 0
    // The probe pauses long in every second pair of blocks, so that every build drops and the time until then can be compared.
    const long = probing && block % 4 > 1
    for (const arm of orderOf(block)) {
      const pause = long ? 400 : edgeMs
      const row = await paused(S[arm], pause)
      put({ r, op: long ? 'long' : 'edge', arm, block, pause, ...row })
      if (arm === ARMS[0] && !long) {
        moved = row.dropped ? -EDGE_STEP_MS : EDGE_STEP_MS
      }
    }
    edgeMs = Math.min(1500, Math.max(20, edgeMs + moved))
  }
  for (const arm of probing ? order : []) {
    const file = `/tmp/serveprobe-${S[arm].pid}.json`
    process.kill(S[arm].pid, 'SIGUSR2')
    for (let i = 0; i < 100 && !existsSync(file); i++) {
      await sleep(100)
    }
    const { rows, gc } = JSON.parse(readFileSync(file, 'utf8'))
    if (!rows.length || !gc.length) {
      throw new Error(`${arm} noted ${rows.length} numbers and ${gc.length} collections`)
    }
    put({ r, op: 'probe', arm, rows, gc })
    rmSync(file)
  }
  for (const arm of order) {
    S[arm].link.close()
    // Only a clean end saves the compile cache.
    if (WINDOWS) {
      writeFileSync(join(builds[arm].slot, '.orcad-stop-request'), '')
    } else {
      process.kill(S[arm].pid, 'SIGTERM')
    }
  }
  for (let i = 0; i < 120 && order.some((arm) => alive(S[arm].pid)); i++) {
    await sleep(500)
  }
  for (const arm of order) {
    put({ r, op: 'end', arm, clean: !alive(S[arm].pid) })
    const saved = join(work, `cache-${arm}`)
    if (!existsSync(saved) && existsSync(join(S[arm].data, CACHE))) {
      cpSync(join(S[arm].data, CACHE), saved, { recursive: true })
    }
    rmSync(join(builds[arm].slot, '.orcad-stop-request'), { force: true })
  }
  killAll(`${work}/`)
  await sleep(2000)
  for (const arm of order) {
    rmSync(S[arm].data, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 })
  }
  put({ r, op: 'done', left: processes().filter((p) => p.command.includes('orcad.js')).length })
}
process.exit(0)

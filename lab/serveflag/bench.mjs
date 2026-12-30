// LAB ONLY. node bench.mjs <serve|ssh> <off,same,on> <rounds> <out.jsonl>   see RULE.md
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

const [kind, armList, roundsText, OUT] = process.argv.slice(2)
const ARMS = armList.split(',')
const MB = 100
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
  const done = x.t1.until(`Q${mark}Z`)
  const c0 = cpu(x.pid)
  const t0 = performance.now()
  x.t1.run('out.js', mb, mark)
  const ms = (await done) - t0
  await sleep(300)
  return { ms, cpu: cpu(x.pid) - c0 }
}

async function delay(x, keys, data) {
  const flood = ++marks
  const echo = ++marks
  const stop = join(data, `stop-${flood}`)
  let ready = x.t2.until(`R${echo}Y`)
  x.t2.run('echo.js', echo)
  await ready
  const flooded = x.t1.until(`Q${flood}Z`)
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
  return all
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

const rotated = (r) => ARMS.map((_, i) => ARMS[(i + r) % ARMS.length])
// Round -1 fills the compile caches and is not counted.
for (let r = -1; r < +roundsText; r++) {
  const S = {}
  const order = r % 2 ? rotated(r + 1) : rotated(r + 1).toReversed()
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
    S[arm] = { arm, data, pid: server.pid, cli: started.cli, ready: started.ready }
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
    await output(x, 10)
  }
  for (let turn = 0; turn < (r < 0 ? 1 : 3); turn++) {
    for (const arm of order) {
      put({ r, op: 'output', arm, turn, ...(await output(S[arm], MB)) })
    }
  }
  for (const arm of order) {
    put({ r, op: 'delay', arm, all: await delay(S[arm], r < 0 ? 20 : 200, S[arm].data) })
  }
  if (r >= 0) {
    // Eight more terminals, each with a full scrollback.
    for (const arm of order) {
      for (let i = 0; i < 8; i++) {
        const t = await S[arm].link.terminal()
        const mark = ++marks
        const done = t.until(`Q${mark}Z`)
        t.run('out.js', 1, mark)
        await done
      }
    }
    // Glibc gets freed memory back only after some idle minutes, and not at the same moment in each server.
    await sleep(240_000)
    for (const arm of order) {
      put({ r, op: 'idle1', arm, ...memory(S[arm].pid) })
    }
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

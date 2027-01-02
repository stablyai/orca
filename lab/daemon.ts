/* oxlint-disable typescript/no-explicit-any -- scratch measuring driver, never merged */
/* daemon.ts KIND EXE OUT [restSeconds]: one terminal daemon alone, 5 shells, its memory by part, then real use. Own folders only. */
import { spawn, execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync, rmSync, readlinkSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { DaemonClient } from '../src/main/daemon/transport/client/daemon-client'
const [, , kind, exe, out, rest = '20'] = process.argv
const PKG = process.env.PKG!,
  H = `${out}/h`
rmSync(H, { recursive: true, force: true })
mkdirSync(`${H}/run`, { recursive: true })
mkdirSync(`${H}/ud`, { recursive: true })
writeFileSync(`${H}/run/t`, 'tok', { mode: 0o600 })
const host = join(PKG, 'resources/bin/orca-terminal-host')
const entry = process.env.ENTRY ?? join(PKG, 'resources/app.asar/out/main/daemon-entry.js')
const args = [
  '--socket',
  `${H}/run/s`,
  '--token',
  `${H}/run/t`,
  '--pid-record',
  `${H}/run/p`,
  '--launch-nonce',
  'n1',
  '--entry-path',
  entry,
  '--app-version',
  '0',
  '--spawner-exec-path',
  exe
]
const env: Record<string, string> = {
  HOME: H,
  PATH: '/usr/bin:/bin',
  LANG: 'C.UTF-8',
  ORCA_USER_DATA: `${H}/ud`,
  ORCA_USER_DATA_PATH: `${H}/ud`,
  TMPDIR: `${H}/run`,
  ORCA_TELEMETRY_DISABLED: '1',
  DO_NOT_TRACK: '1',
  ORCA_TERMINAL_HOST_BIN: host,
  ORCA_APP_RESOURCES_PATH: join(PKG, 'resources'),
  ...(kind === 'node' ? { ELECTRON_RUN_AS_NODE: '1' } : { BUN_OPTIONS: '--smol' }),
  ...JSON.parse(process.env.EXTRA || '{}')
}
const mem = () =>
  Object.fromEntries(
    readFileSync('/proc/meminfo', 'utf8')
      .split('\n')
      .filter((l) =>
        /^(MemFree|MemAvailable|Cached|Buffers|Slab|SUnreclaim|PageTables|AnonPages|Mapped):/.test(
          l
        )
      )
      .map((l) => {
        const a = l.split(/:\s+/)
        return [a[0], Number.parseInt(a[1]) / 1024]
      })
  )
const slab = () =>
  process.env.SUDO
    ? Object.fromEntries(
        execFileSync('sudo', ['cat', '/proc/slabinfo'])
          .toString()
          .split('\n')
          .filter((l) => /^(vm_area_struct|maple_node|vma_lock) /.test(l))
          .map((l) => {
            const a = l.split(/\s+/)
            return [a[0], (+a[1] * +a[3]) / 2 ** 20]
          })
      )
    : {}
const mem0 = { ...mem(), ...slab() }
const t0 = performance.now()
const child = spawn(
  exe,
  kind === 'node' ? [entry, ...args] : ['--orca-internal-child', 'daemon-entry', ...args],
  { cwd: H, env, stdio: ['ignore', 'ignore', 'pipe'] }
)
let err = ''
child.stderr!.on('data', (d) => (err += d))
child.on('exit', (c, s) => {
  err += `exit ${c} ${s}`
})
const client = new DaemonClient({ socketPath: `${H}/run/s`, tokenPath: `${H}/run/t` })
for (let i = 0; ; i++) {
  try {
    await client.ensureConnected()
    break
  } catch (e) {
    if (performance.now() - t0 > +(process.env.WAIT || 2000) || child.exitCode !== null) {
      console.error(err, e)
      process.exit(1)
    }
    await sleep(10)
  }
}
const res: any = { kind, exe, readyMs: Math.round(performance.now() - t0) }
const got: Record<string, string> = {}
let wake = () => {}
client.onEvent((e: any) => {
  const p = e?.payload,
    id = e?.sessionId ?? p?.sessionId
  if (p?.data) {
    got[id] = ((got[id] ?? '') + p.data).slice(-4e5)
    wake()
  }
})
const until = async (
  id: string,
  f: (s: string) => boolean,
  ms = Math.max(20000, +(process.env.WAIT || 0))
) => {
  const end = performance.now() + ms
  while (!f(got[id] ?? '')) {
    if (performance.now() > end) {
      throw new Error(`no answer ${id}: ${JSON.stringify((got[id] ?? '').slice(-300))} ${err}`)
    }
    await new Promise<void>((r) => {
      const t = setTimeout(r, 200)
      wake = () => {
        clearTimeout(t)
        r()
      }
    })
  }
}
const open = async (id: string) => {
  const t = performance.now()
  await client.request('createOrAttach', {
    sessionId: id,
    cols: 120,
    rows: 30,
    cwd: H,
    env: { PS1: '$ ' },
    shellOverride: '/bin/sh'
  })
  await until(id, (s) => s.includes('$ '))
  return Math.round((performance.now() - t) * 10) / 10
}
const key = async (id: string) => {
  got[id] = ''
  const t = performance.now()
  client.notify('write', { sessionId: id, data: 'x' })
  await until(id, (s) => s.includes('x'))
  return Math.round((performance.now() - t) * 100) / 100
}
const faults = () => {
  const a = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')
  return { min: +a[7], maj: +a[9], cpu: +a[11] + +a[12] }
}
const roll = (pid: number, exe: string) => {
  const o: any = { pss: 0, own: 0, program: 0, files: 0 }
  let g = ''
  for (const l of readFileSync(`/proc/${pid}/smaps`, 'utf8').split('\n')) {
    const m = /^[0-9a-f]+-[0-9a-f]+ \S+ \S+ \S+ (\d+)\s*(.*)$/.exec(l)
    if (m) {
      g = m[2] === exe ? 'program' : m[1] !== '0' ? 'files' : 'own'
      continue
    }
    const v = /^(\w+):\s+(\d+)/.exec(l)
    if (!v) {
      continue
    }
    const n = +v[2] / 1024
    if (v[1] === 'Pss') {
      o.pss += n
    }
    if (v[1] === 'Anonymous') {
      o.own += n
    }
    if (v[1] === 'Pss') {
      if (g === 'program') {
        o.program += n
      }
      if (g === 'files') {
        o.files += n
      }
    }
  }
  for (const k in o) {
    o[k] = Math.round(o[k] * 10) / 10
  }
  return o
}
res.open = []
for (let i = 0; i < (process.env.STARTONLY ? 1 : 5); i++) {
  res.open.push(await open(`s${i}`))
}
const pid = child.pid!,
  real = readlinkSync(`/proc/${pid}/exe`)
if (process.env.STARTONLY) {
  if (process.env.NEED) {
    execFileSync('sudo', [
      'python3',
      '-I',
      join(import.meta.dirname, 'pages.py'),
      String(pid),
      real,
      process.env.NEED
    ])
  }
  Object.assign(res, { real, faults: faults(), err: err.slice(0, 400) })
  if (process.env.PSSWAIT) {
    await sleep(+process.env.PSSWAIT * 1000)
    res.pss = roll(pid, real)
  }
  writeFileSync(`${out}/result.json`, JSON.stringify(res))
  console.log(JSON.stringify(res))
  client.disconnect()
  child.kill('SIGTERM')
  await Promise.race([new Promise((r) => child.once('exit', r)), sleep(5000)])
  child.kill('SIGKILL')
  process.exit(0)
}
const look = (label: string) => {
  if (process.env.MAPS) {
    console.error(
      label,
      execFileSync('python3', ['-I', join(import.meta.dirname, 'split.py'), String(pid), real])
        .toString()
        .trim()
    )
  }
  res[label] = {
    cached: +execFileSync(process.env.SUDO ? 'sudo' : 'env', [
      'python3',
      '-I',
      join(import.meta.dirname, 'cached.py'),
      real
    ]).toString(),
    ...roll(pid, real),
    ...faults()
  }
  if (kind !== 'node' && !process.env.NOPARTS) {
    const text = execFileSync('python3', [
      '-I',
      join(import.meta.dirname, 'pages.py'),
      String(pid),
      real,
      `${out}/pages-${label}.json`
    ]).toString()
    res[label].parts = Object.fromEntries(
      text
        .split('\n')
        .filter((l) => /^(\.|total)/.test(l))
        .map((l) => {
          const a = l.trim().split(/\s+/)
          return [a[0], a.slice(1).map(Number)]
        })
    )
  }
}
res.warmKey = await key('s0')
client.notify('write', { sessionId: 's0', data: 'clear\r' })
await sleep(3000)
look('early')
if (process.env.AFTERREADY) {
  execFileSync('bash', ['-c', process.env.AFTERREADY])
}
if (process.env.WARM2) {
  await sleep(+process.env.WARM2 * 1000)
  res.warmKey2 = await key('s0')
}
await sleep(+rest * 1000)
look('rest')
res.mem = [mem0, { ...mem(), ...slab() }]
res.maps = readFileSync(`/proc/${pid}/maps`, 'utf8').split('\n').length - 1
const core = (n: string) => {
  if (process.env.CORE) {
    execFileSync('python3', ['-I', join(import.meta.dirname, 'core.py'), real, `${out}/core-${n}`])
  }
}
core('a')
const f0 = faults()
res.firstKey = await key('s0')
core('b')
const ks: number[] = []
for (let i = 0; i < 40; i++) {
  ks.push(await key('s0'))
  await sleep(20)
}
ks.sort((a, b) => a - b)
res.keyP50 = ks[20]
res.keyMax = ks[39]
{
  const f = faults()
  core('c')
  res.keyFaults = [f.min - f0.min, f.maj - f0.maj]
}
client.notify('write', { sessionId: 's0', data: '\x15' })
await sleep(200)
{
  const a = faults()
  res.open6 = await open('s6')
  const b = faults()
  res.openFaults = [b.min - a.min, b.maj - a.maj]
}
{
  const a = faults()
  setTimeout(() => {}, 0)
  const t = performance.now()
  got.s1 = ''
  client.notify('write', { sessionId: 's1', data: 'seq 1 300000; echo do""ne\r' })
  await until('s1', (s) => s.includes('done'), 60000)
  res.floodMs = Math.round(performance.now() - t)
  const b = faults()
  res.floodFaults = [b.min - a.min, b.maj - a.maj]
}
await sleep(3000)
look('used')
if (process.env.REST2) {
  await sleep(+process.env.REST2 * 1000)
  const a = faults()
  res.key2 = await key('s0')
  const b = faults()
  res.key2Faults = [b.min - a.min, b.maj - a.maj]
}
if (process.env.CAPS) {
  const g = `/sys/fs/cgroup${readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('::')[1]}`
  if (!g.includes('/run-')) {
    throw new Error(`not in its own group: ${g}`)
  }
  const st = () => {
    const o: any = Object.fromEntries(
      readFileSync(`${g}/memory.stat`, 'utf8')
        .split('\n')
        .map((l) => l.split(' '))
    )
    const m = (k: string) => Math.round(+o[k] / 104857.6) / 10
    return {
      current: Math.round(+readFileSync(`${g}/memory.current`, 'utf8') / 104857.6) / 10,
      swap: Math.round(+readFileSync(`${g}/memory.swap.current`, 'utf8') / 104857.6) / 10,
      anon: m('anon'),
      file: m('file'),
      mapped: m('file_mapped'),
      refault: +o.workingset_refault_file + +o.workingset_refault_anon,
      pss: roll(pid, real).pss,
      available: +/MemAvailable:\s+(\d+)/.exec(readFileSync('/proc/meminfo', 'utf8'))![1] / 1024
    }
  }
  await sleep(20000)
  res.caps = [{ cap: 'none', ...st() }]
  for (const cap of process.env.CAPS.split(',')) {
    writeFileSync(`${g}/memory.max`, `${cap}M`)
    await sleep(8000)
    const a = st()
    const k: number[] = []
    for (let i = 0; i < 10; i++) {
      await sleep(2000)
      k.push(await key('s0'))
    }
    const b = st()
    res.caps.push({
      cap,
      ...b,
      refault: b.refault - a.refault,
      keyMedian: k.sort((x, y) => x - y)[5],
      keyMax: k[9]
    })
  }
  writeFileSync(`${g}/memory.max`, 'max')
}
if (process.env.LATER) {
  await sleep(+process.env.LATER * 1000)
  look('later')
}
res.err = err.slice(0, 400)
writeFileSync(`${out}/result.json`, JSON.stringify(res, null, 1))
console.log(JSON.stringify(res))
if (err) {
  console.error('stderr', err.slice(0, 500))
}
client.disconnect()
child.kill('SIGTERM')
await Promise.race([new Promise((r) => child.once('exit', r)), sleep(5000)])
if (child.exitCode === null && child.signalCode === null) {
  child.kill('SIGKILL')
}
process.exit(0)

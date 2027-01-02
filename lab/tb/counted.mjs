// LAB ONLY. node counted.mjs DIR HOST OUT: DIR holds main, main2, fix, fix2. First whole takeovers, main and fix in turn; then a stop at each step.
import { spawn, spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { loadavg, tmpdir } from 'node:os'
const [, , DIR, HOST, OUT] = process.argv,
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  num = (k, d) => Number(process.env[k] ?? d)
const PAIRS = num('PAIRS', 50),
  DEATHS = num('DEATHS', 20),
  LANES = num('LANES', 6),
  ONLY = process.env.ONLY
const env = Object.fromEntries(
  Object.entries(process.env).filter(([k]) => !/^ORCA_|^ELECTRON|^CLAUDE/.test(k))
)
Object.assign(env, {
  ORCA_BACKGROUND_LAUNCH: '1',
  ORCA_TELEMETRY_DISABLED: '1',
  DO_NOT_TRACK: '1',
  ORCA_TERMINAL_HOST_BIN: HOST
})
fs.mkdirSync(OUT, { recursive: true })
const app = (lab, ud, version, mode) =>
  new Promise((done) => {
    let o = '',
      e = ''
    const c = spawn(process.execPath, [join(DIR, lab, 'session.mjs'), ud, version, mode], {
      env,
      windowsHide: true
    })
    const t = setTimeout(() => c.kill('SIGKILL'), 120000)
    c.stdout.on('data', (d) => (o += d))
    c.stderr.on('data', (d) => (e += d))
    c.on('exit', (code, signal) => {
      clearTimeout(t)
      try {
        done(JSON.parse(o.trim().split('\n').at(-1)))
      } catch {
        done({ bad: `${code} ${signal} ${o.slice(-300)} ${e.slice(-1500)}` })
      }
    })
  })
// A process number is used again soon on Windows and Mac, so a process counts as ours only if it was born before we knew its number.
let ask
if (process.platform === 'win32') {
  const sh = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `while ($null -ne ($l = [Console]::In.ReadLine())) { $r = @(); foreach ($i in $l.Split(',')) { try { $r += "$i=" + ([DateTimeOffset](Get-Process -Id ([int]$i) -ErrorAction Stop).StartTime).ToUnixTimeMilliseconds() } catch {} }; [Console]::Out.WriteLine('R' + ($r -join ',')) }`
    ],
    { windowsHide: true, stdio: ['pipe', 'pipe', 'inherit'] }
  )
  const waiting = []
  let text = ''
  sh.stdout.on('data', (d) => {
    const l = (text + d).split('\n')
    text = l.pop()
    for (const x of l) {
      waiting.shift()(
        new Map(
          x
            .trim()
            .slice(1)
            .split(',')
            .filter(Boolean)
            .map((y) => y.split('=').map(Number))
        )
      )
    }
  })
  sh.unref()
  ask = (pids) =>
    new Promise((ok) => {
      waiting.push(ok)
      sh.stdin.write(`${pids.join(',')}\n`)
    })
} else if (process.platform === 'darwin') {
  ask = async (pids) => {
    const r = spawnSync('ps', ['-o', 'pid=,stat=,lstart=', '-p', pids.join(',')], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' }
    })
    return new Map(
      r.stdout
        .split('\n')
        .map((l) => /^\s*(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(l))
        .filter((m) => m && !m[2].startsWith('Z'))
        .map((m) => [Number(m[1]), Date.parse(m[3])])
    )
  }
} else {
  ask = async (pids) => new Map(pids.filter(running).map((p) => [p, 0]))
}
function running(p) {
  try {
    process.kill(p, 0)
    return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${p}/stat`, 'utf8'))
  } catch (e) {
    return e.code === 'EPERM'
  }
}
/** Of these process numbers, known since these times, the ones whose process still runs. */
const ours = async (known) => {
  const list = [...known].filter(([p]) => p && p !== process.pid)
  if (!list.length) {
    return []
  }
  const born = await ask(list.map(([p]) => p))
  return list.filter(([p, t]) => born.has(p) && born.get(p) <= t + 50).map(([p]) => p)
}
const table = () =>
  spawnSync('ps', ['-axo', 'pid=,ppid=,pcpu=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .stdout.split('\n')
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m[1]), ppid: Number(m[2]), cpu: Number(m[3]), cmd: m[4] }))
/** How full and how busy a Mac is before a run, so a machine that fills up shows itself. */
const busy = () => {
  const all = table(),
    n = {}
  for (const p of all) {
    const k = p.cmd.split(' ')[0].split('/').at(-1)
    n[k] = (n[k] ?? 0) + 1
  }
  return {
    processes: all.length,
    load: loadavg()[0],
    most: Object.entries(n)
      .toSorted((x, y) => y[1] - x[1])
      .slice(0, 6),
    busiest: all
      .toSorted((x, y) => y.cpu - x.cpu)
      .slice(0, 5)
      .map((p) => [p.cpu, p.cmd.slice(0, 90)])
  }
}
const read = (f) => {
  try {
    return fs.readFileSync(f, 'utf8').trim()
  } catch {
    return null
  }
}
const points = (d) =>
  (read(join(d, 'lab-points')) ?? '')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
/** What the host sent for the terminal that counts, all daemons together: lines that came twice, and who read them. */
const stream = (d) => {
  const all = (read(join(d, 'lab-bytes')) ?? '')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
    .filter((x) => x[2] === 1)
  let text = ''
  const from = []
  for (const [at, pid, , data] of all) {
    from.push([text.length, at, pid])
    text += Buffer.from(data, 'base64').toString('latin1')
  }
  // Blanked, not cut, so places stay right.
  // oxlint-disable-next-line no-control-regex
  text = text.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, (x) => ' '.repeat(x.length))
  const seen = new Map()
  for (const m of text.matchAll(/N (\d+) \./g)) {
    seen.set(m[1], [...(seen.get(m[1]) ?? []), m.index])
  }
  const twice = [...seen].filter(([, l]) => l.length > 1)
  return {
    lines: seen.size,
    twice: twice.length,
    where: twice
      .slice(0, 3)
      .map(([n, l]) => [
        n,
        ...l.map((i) => [
          from.findLast((f) => f[0] <= i)?.slice(1),
          text.slice(Math.max(0, i - 60), i + 60)
        ])
      ])
  }
}
const rows = []
const keep = (v) => {
  rows.push(v)
  fs.writeFileSync(join(OUT, 'rows.json'), JSON.stringify(rows))
  console.log(JSON.stringify(v))
}
const STEP = {
  before: '1 before the claim|die',
  claimed: '2 claimed|die',
  adopted: '3 adopted|die',
  resumed: '4 resumed|die',
  throws: '2 claimed|throw',
  app: '2 claimed|app',
  'hold-die': '2 claimed|hold-die|3000',
  'hold-go': '2 claimed|hold-go|3000'
}
// x- before a name: the update also changes the daemon's protocol.
const CROSS = process.env.CROSS === '1',
  X = CROSS ? 'x-' : '',
  next = (w) => (CROSS ? `${w}p` : `${w}2`)
const one = async (step, rep, from, to) => {
  const name = X + step
  const ud = fs.mkdtempSync(join(tmpdir(), 'tk-')),
    d = join(ud, 'daemon'),
    v = { name, rep, from, to },
    pids = new Map(),
    know = (p, t = Date.now()) => {
      if (p && !(pids.get(p) <= t)) {
        pids.set(p, t)
      }
    }
  if (process.platform === 'darwin') {
    v.before = busy()
  }
  const end = async () => {
    for (const p of points(d)) {
      know(p.pid, p.at)
    }
    const mine = await ours(pids)
    if (process.platform !== 'win32') {
      // A run that broke early never learnt all its numbers: its folder's name and its parents tell.
      const all = table()
      mine.push(...all.filter((p) => p.cmd.includes(ud)).map((p) => p.pid))
      for (let i = 0; i < mine.length; i++) {
        mine.push(
          ...all.filter((p) => p.ppid === mine[i] && !mine.includes(p.pid)).map((p) => p.pid)
        )
      }
    }
    for (const p of new Set(mine)) {
      try {
        process.kill(p, 'SIGKILL')
      } catch {}
    }
    await sleep(300)
    try {
      fs.rmSync(ud, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    } catch {}
  }
  if (STEP[step]) {
    fs.mkdirSync(d, { recursive: true })
    fs.writeFileSync(join(d, 'lab-rec'), '')
  }
  const a = await app(from, ud, '1.0.0', 'make')
  if (a.bad || !a.pids) {
    v.bad = a.bad ?? JSON.stringify(a).slice(0, 600)
    if (process.platform === 'darwin') {
      v.machine = busy()
      v.logs = fs.existsSync(d)
        ? fs.readdirSync(d).map((f) => [f, f.endsWith('.log') ? read(join(d, f))?.slice(-900) : ''])
        : 'no folder'
    }
    keep(v)
    return end()
  }
  const old = a.launch.pid,
    shells = a.pids,
    living = async () => {
      const up = await ours(pids)
      return Object.keys(shells)
        .filter((k) => up.includes(shells[k]))
        .join('')
    }
  for (const p of [old, a.hostPid, ...Object.values(shells)]) {
    know(p)
  }
  const note = (x) => {
    for (const s of x?.seen ?? []) {
      know(s.pid)
      know(s.holder)
    }
    know(x?.launch?.pid)
    know(x?.respawn?.pid)
    return x
  }
  const ownerFile = fs.readdirSync(d).find((f) => f.endsWith('.owner')),
    owner = () => (ownerFile ? read(join(d, ownerFile)) : null)
  v.owner = [owner()]
  fs.rmSync(join(d, 'lab-points'), { force: true })
  if (STEP[step]) {
    fs.writeFileSync(join(d, 'lab-do'), STEP[step])
  }
  let b = note(await app(to, ud, '2.0.0', 'open'))
  if (step === 'app') {
    v.appDied = !!b.bad
    b = note(await app(to, ud, '2.0.0', 'again'))
  }
  const ps = points(d),
    at = ps.find((p) => p.n.startsWith('lab:'))?.at
  v.did = ps.some((p) => p.n.startsWith('lab:'))
  v.steps = ps.map((p) => `${(p.at - ps[0].at).toFixed(1)} ${p.n}`)
  v.owner.push(owner())
  Object.assign(v, {
    launch: b.launch,
    window: b.window,
    seen: b.seen,
    listed: b.alive,
    size: b.size,
    lines: b.lines,
    twice: b.twice,
    failed: b.failed,
    bad: b.bad,
    said: b.said,
    old: (await ours([[old, pids.get(old)]])).length === 1,
    shells: await living(),
    moved: b.moved,
    respawn: b.respawn,
    server: b.seen?.at(-1)?.holder === old ? 'old' : 'new'
  })
  if (STEP[step]) {
    const since = at ? performance.timeOrigin + performance.now() - at : 0,
      wait = async () => {
        const left = 75000 - (performance.timeOrigin + performance.now() - at)
        if (at && left > 0) {
          await sleep(left)
        }
      }
    v.firstLookAfter = Math.round(since)
    if (rep % 2) {
      await wait()
      v.at75 = await living()
    }
    // The next start of the app, which takes over from whoever holds the terminals now.
    const c = note(await app(CROSS ? to : to === 'main' ? 'main2' : 'fix2', ud, '3.0.0', 'open'))
    v.next = {
      launch: c.launch,
      said: c.said,
      seen: c.seen?.at(-1),
      listed: c.alive,
      lines: c.lines,
      twice: c.twice,
      size: c.size,
      bad: c.bad,
      shells: await living(),
      server: c.seen?.at(-1)?.holder === old ? 'old' : 'new',
      tookOver: points(d).filter((p) => p.n === '7 moved in').length
    }
    if (!(rep % 2)) {
      await wait()
      v.at75 = await living()
    }
  }
  if (STEP[step]) {
    v.stream = stream(d)
    if (process.env.RAW) {
      const raw = (read(join(d, 'lab-bytes')) ?? '')
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l))
      v.raw = [...new Set(raw.map((x) => x[2]))].map((id) => {
        const mine = raw.filter((x) => x[2] === id),
          text = Buffer.concat(mine.map((x) => Buffer.from(x[3], 'base64'))).toString('latin1')
        return {
          id,
          parts: mine.length,
          by: [...new Set(mine.map((x) => x[1]))],
          size: text.length,
          head: text.slice(0, 1500),
          tail: text.slice(-1500)
        }
      })
      v.files = fs.readdirSync(d)
    }
  }
  v.log = [d, join(ud, 'logs')]
    .flatMap((x) => (fs.existsSync(x) ? fs.readdirSync(x).map((f) => join(x, f)) : []))
    .filter((f) => f.endsWith('.log'))
    .flatMap((f) => (read(f) ?? '').split('\n'))
    .filter((l) => /handover|orphan|scope|host/.test(l))
    .slice(-40)
    .map((l) => l.slice(0, 260))
  keep(v)
  await end()
}
if (!ONLY || ONLY === 'whole') {
  for (let i = 0; i < PAIRS; i++) {
    for (const w of i % 2 ? ['fix', 'main'] : ['main', 'fix']) {
      await one('whole', i, w, next(w))
    }
  }
}
if (ONLY !== 'whole') {
  const jobs = []
  for (let i = 0; i < DEATHS; i++) {
    for (const s of Object.keys(STEP)) {
      if (!ONLY || ONLY.split(',').includes(s)) {
        jobs.push([s, i, 'fix', next('fix')])
        if (i < 3 && /claimed|throws|hold-go/.test(s)) {
          jobs.push([s, i, 'main', next('main')], [s, i, 'main', next('fix')])
        } else if (/before|hold-go/.test(s)) {
          // Main keeps its terminals here too, so it shows which oddities are not the fix's.
          jobs.push([s, i, 'main', next('main')])
        }
      }
    }
  }
  await Promise.all(
    Array.from({ length: LANES }, async () => {
      while (jobs.length) {
        await one(...jobs.shift()).catch((e) =>
          keep({ name: 'harness', bad: String(e.stack).slice(0, 500) })
        )
      }
    })
  )
}
// The helper that reads birth times would keep this process open on Windows.
process.exit(0)

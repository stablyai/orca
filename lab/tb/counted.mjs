// LAB ONLY. node counted.mjs DIR HOST OUT: DIR holds main, main2, fix, fix2. First whole takeovers, main and fix in turn; then a stop at each step.
import { spawn } from 'node:child_process'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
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
        done({ bad: `${code} ${signal} ${o.slice(-300)} ${e.slice(-600)}` })
      }
    })
  })
const alive = (p) => {
  try {
    process.kill(p, 0)
  } catch (e) {
    return e.code === 'EPERM'
  }
  if (process.platform === 'linux') {
    try {
      return !/^\d+ \(.*\) Z/.test(fs.readFileSync(`/proc/${p}/stat`, 'utf8'))
    } catch {
      return false
    }
  }
  return true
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
    pids = new Set()
  const end = async () => {
    for (const p of points(d)) {
      pids.add(p.pid)
    }
    for (const p of pids) {
      if (p && p !== process.pid && alive(p)) {
        try {
          process.kill(p, 'SIGKILL')
        } catch {}
      }
    }
    await sleep(300)
    try {
      fs.rmSync(ud, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 })
    } catch {}
  }
  const a = await app(from, ud, '1.0.0', 'make')
  if (a.bad || !a.pids) {
    v.bad = a.bad ?? JSON.stringify(a).slice(0, 600)
    keep(v)
    return end()
  }
  const old = a.launch.pid,
    shells = a.pids,
    living = () =>
      Object.keys(shells)
        .filter((k) => alive(shells[k]))
        .join('')
  for (const p of [old, a.hostPid, ...Object.values(shells)]) {
    pids.add(p)
  }
  const note = (x) => {
    for (const s of x?.seen ?? []) {
      pids.add(s.pid)
      pids.add(s.holder)
    }
    pids.add(x?.launch?.pid)
    pids.add(x?.respawn?.pid)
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
    failed: b.failed,
    bad: b.bad,
    said: b.said,
    old: alive(old),
    shells: living(),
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
      v.at75 = living()
    }
    // The next start of the app, which takes over from whoever holds the terminals now.
    const c = note(await app(CROSS ? to : to === 'main' ? 'main2' : 'fix2', ud, '3.0.0', 'open'))
    v.next = {
      launch: c.launch,
      said: c.said,
      seen: c.seen?.at(-1),
      listed: c.alive,
      lines: c.lines,
      size: c.size,
      bad: c.bad,
      shells: living(),
      server: c.seen?.at(-1)?.holder === old ? 'old' : 'new',
      tookOver: points(d).filter((p) => p.n === '7 moved in').length
    }
    if (!(rep % 2)) {
      await wait()
      v.at75 = living()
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

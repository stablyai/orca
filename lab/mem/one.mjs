/* oxlint-disable curly, no-unused-vars, prefer-template -- throwaway measuring code */
// one.mjs <install> <client.cjs> <kind> <rate> <delay> <natural|forced> <out.json>: one real server, one real terminal, one app client
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import { join } from 'node:path'
const [install, client, kind, rate, delay, mode, outFile] = process.argv.slice(2)
const SECS = +(process.env.SECS ?? 60),
  IDLE = +(process.env.IDLE ?? 60)
const L = '/tmp/lab-mem',
  work = fs.mkdtempSync('/tmp/lab-run-'),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms))
fs.rmSync(L, { recursive: true, force: true })
for (const d of [L, `${work}/home`, `${work}/project`, `${work}/server`, `${work}/client`])
  fs.mkdirSync(d, { recursive: true })
fs.writeFileSync(`${L}/conf.json`, JSON.stringify({ delay: +delay }))
const orca = join(install, 'bin', 'orca-ide')
const env = (profile) => ({
  PATH: process.env.PATH,
  LANG: 'en_US.UTF-8',
  SHELL: '/bin/bash',
  HOME: `${work}/home`,
  XDG_RUNTIME_DIR: `${work}/home`,
  DBUS_SESSION_BUS_ADDRESS: `unix:path=${work}/home/none`,
  ORCA_USER_DATA_PATH: `${work}/${profile}`,
  ORCA_BACKGROUND_LAUNCH: '1',
  ORCA_TELEMETRY_DISABLED: '1',
  DO_NOT_TRACK: '1'
})
// The server keeps stderr open, so that goes to a file.
const cli = (profile, args) => {
  const fd = fs.openSync(`${work}/${profile}.err`, 'a')
  const r = spawnSync(orca, args, {
    cwd: `${work}/project`,
    env: env(profile),
    encoding: 'utf8',
    timeout: 120000,
    stdio: ['ignore', 'pipe', fd]
  })
  fs.closeSync(fd)
  if (r.status !== 0)
    throw new Error(
      `${args.filter((a) => a.length < 60).join(' ')}: ${r.status} ${r.stdout.slice(-400)} ${fs.readFileSync(`${work}/${profile}.err`, 'utf8').slice(-600)}`
    )
  return r.stdout.trim()
}
const procs = () =>
  fs
    .readdirSync('/proc')
    .filter((p) => /^\d+$/.test(p))
    .flatMap((p) => {
      try {
        const cmd = fs.readFileSync(`/proc/${p}/cmdline`, 'utf8').replaceAll('\0', ' ').trim()
        const exe = fs.readlinkSync(`/proc/${p}/exe`)
        if (!exe.startsWith(install) && !cmd.includes(install)) return []
        // `timeout` has the install among its arguments too.
        if (+p === process.pid || +p === process.ppid) return []
        const pss = +(
          /^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${p}/smaps_rollup`, 'utf8'))?.[1] ?? 0
        )
        return [{ pid: +p, exe, cmd: cmd.slice(0, 300), pss: Math.round(pss / 1024) }]
      } catch {
        return []
      }
    })
let app
const result = { kind, rate: +rate, delay: +delay, mode, runtime: null }
try {
  const recipe = JSON.parse(
    cli('server', ['serve', '--recipe-json', '--project-root', `${work}/project`, '--port', '0'])
      .split('\n')
      .at(-1)
  )
  const code = recipe.pairingCode ?? recipe.connection?.pairingCode
  cli('client', [
    '--pairing-code',
    code,
    'repo',
    'add',
    '--path',
    `${work}/project`,
    '--kind',
    'folder',
    '--json'
  ])
  const handle = JSON.parse(
    cli('client', [
      '--pairing-code',
      code,
      'terminal',
      'create',
      '--worktree',
      `path:${work}/project`,
      '--json'
    ])
  ).result.terminal.handle
  const seen = `${work}/seen.json`
  app = spawn(
    'node',
    ['-r', `${import.meta.dirname}/../flood/pre.cjs`, client, code, handle, seen],
    {
      env: env('client'),
      stdio: ['ignore', 'pipe', fs.openSync(`${work}/app.err`, 'w')]
    }
  )
  await new Promise((ok, no) => {
    app.stdout.on('data', (d) => /subscribed/.test(d) && ok())
    app.on('exit', () =>
      no(new Error('client ended: ' + fs.readFileSync(`${work}/app.err`, 'utf8').slice(0, 800)))
    )
    setTimeout(() => no(new Error('client did not subscribe')), 40000).unref()
  })
  await sleep(4000)
  const probe = fs.readdirSync(L).filter((f) => f.startsWith('probe-'))
  const live = probe.filter((f) => fs.existsSync(`/proc/${/\d+/.exec(f)[0]}`))
  if (live.length !== 1) throw new Error('probes: ' + probe.join())
  const pid = +/\d+/.exec(live[0])[0]
  const read = (f) =>
    fs
      .readFileSync(`${L}/${f}`, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
  const pss = []
  const look = setInterval(
    () => pss.push({ at: Date.now(), procs: procs().map(({ pid: p, pss: m }) => [p, m]) }),
    2000
  )
  cli('client', [
    '--pairing-code',
    code,
    'terminal',
    'send',
    '--terminal',
    handle,
    '--text',
    `python3 -I ${import.meta.dirname}/flood.py ${kind} ${rate} ${SECS}`,
    '--enter',
    '--json'
  ])
  const flood = () => {
    try {
      return JSON.parse(fs.readFileSync(`${L}/flood.json`, 'utf8'))
    } catch {
      return {}
    }
  }
  const t = Date.now()
  let lastGc = Date.now()
  while (!flood().end) {
    if (Date.now() - t > (SECS + 60) * 1000) throw new Error('the flood did not end')
    if (mode === 'forced' && Date.now() - lastGc > 5000) {
      fs.writeFileSync(`${L}/gc`, '')
      lastGc = Date.now()
    }
    await sleep(250)
  }
  const f = flood()
  if (mode === 'forced') {
    // What stays once everything has arrived, against the natural run's idle minute.
    for (let i = 0; i < 4; i++) {
      await sleep(4000)
      fs.writeFileSync(`${L}/gc`, '')
    }
    await sleep(2500)
  } else {
    await sleep(IDLE * 1000)
    fs.writeFileSync(`${L}/gc`, '')
    await sleep(5000)
    fs.writeFileSync(`${L}/gc`, '')
    await sleep(5000)
  }
  clearInterval(look)
  const s = JSON.parse(fs.readFileSync(seen, 'utf8'))
  const pictures = fs.existsSync(`${L}/pictures.jsonl`) ? read('pictures.jsonl') : []
  Object.assign(result, {
    runtime: read(live[0])[0].bun ? 'bun' : 'node',
    pid,
    flood: f,
    probe: read(live[0]).map((r) => [
      r.kind,
      r.at - f.start,
      r.rss,
      r.heapTotal,
      r.heapUsed,
      r.external,
      r.arrayBuffers
    ]),
    pictures: pictures.map((r) => [r.at - f.start, r.rows, r.size]),
    pss: pss.map((r) => [r.at - f.start, r.procs]),
    procs: procs(),
    seen: { ...s, rows: undefined },
    ended: s.rows.some((r) => r.startsWith(`FLOOD ENDED ${f.sent}`)),
    screen: s.rows.slice(-4)
  })
  if (!result.ended)
    throw new Error('the app does not show the end: ' + JSON.stringify(s).slice(0, 600))
  if (s.closed || s.error) throw new Error('the connection broke: ' + s.closed + s.error)
} catch (e) {
  result.fail = String(e.stack ?? e).slice(0, 1500)
}
fs.writeFileSync(outFile, JSON.stringify(result))
app?.kill('SIGKILL')
for (const p of procs())
  try {
    process.kill(p.pid, 'SIGKILL')
  } catch {}
await sleep(1000)
fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 })
console.log(outFile.split('/').at(-1), result.fail ?? `ok ${result.runtime}`)
process.exit(result.fail ? 1 : 0)

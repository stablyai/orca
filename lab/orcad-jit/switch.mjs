import { spawn } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createConnection } from 'node:net'
const W = import.meta.dirname,
  root = join(W, 'runs/switch')
rmSync(root, { recursive: true, force: true })
const h = join(root, 'h'),
  u = join(root, 'u'),
  repo = join(root, 'repo')
for (const d of [h, u, repo]) {
  mkdirSync(d, { recursive: true })
}
const L = join(W, 'slots', process.argv[2]),
  P = JSON.parse(readFileSync(join(L, 'orcad-runtime-fallback.json'))).pairs[0],
  node = join(
    L,
    'runtimes',
    readdirSync(join(L, 'runtimes')).find((d) => d.startsWith('node-')),
    'bin/node'
  ),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const env = {
  HOME: h,
  USER: 'b',
  SHELL: '/bin/bash',
  PATH: '/usr/bin:/bin',
  LANG: 'C.UTF-8',
  TERM: 'xterm-256color',
  ORCA_USER_DATA: u,
  ORCA_BACKGROUND_LAUNCH: '1',
  ORCA_ORCAD_MANAGED_ACTIVATION_ROOT: join(root, 'act'),
  XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR,
  DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS
}
let c, m
const boot = async (v) => {
  const cmd =
    v === 'node'
      ? [node, '--max-semi-space-size=8', join(L, `orcad-${P.node}`, 'orcad.js')]
      : [join(L, `orcad-${P.bun}`, 'orcad')]
  c = spawn(cmd[0], [...cmd.slice(1), '--json', '--port', '0', '--no-pairing'], {
    env,
    cwd: h,
    stdio: ['ignore', 'pipe', 'ignore']
  })
  const r = await new Promise((ok, no) => {
    let o = ''
    c.stdout.on('data', (d) => {
      o += d
      const l = o.split('\n').find((x) => x.includes('orca_server_ready') && x.endsWith('}'))
      if (l) {
        ok(JSON.parse(l))
      }
    })
    c.on('exit', (k) => no(new Error(`exit ${k}`)))
  })
  m = JSON.parse(readFileSync(join(u, 'orca-runtime.json')))
  return r.health.terminalDaemon.pid
}
const rpc = (method, params = null) =>
  new Promise((ok, no) => {
    const s = createConnection(m.transports.find((t) => t.kind === 'unix').endpoint)
    let b = ''
    s.on('error', no)
    s.on('connect', () =>
      s.write(`${JSON.stringify({ id: '1', authToken: m.authToken, method, params })}\n`)
    )
    s.on('data', (d) => {
      b += d
      if (b.endsWith('\n')) {
        const l = b
          .trim()
          .split('\n')
          .map((x) => JSON.parse(x))
          .find((x) => !x._keepalive)
        if (l) {
          s.destroy()
          if (l.ok) {
            ok(l.result)
          } else {
            no(new Error(JSON.stringify(l.error)))
          }
        }
      }
    })
  })
const stop = (sig) =>
  new Promise((r) => {
    c.removeAllListeners('exit')
    c.once('exit', r)
    c.kill(sig)
  })
const read = async (t, re) => {
  for (let i = 0; i < 150; i++) {
    const x = re.exec(JSON.stringify((await rpc('terminal.read', { terminal: t })).terminal.tail))
    if (x) {
      return x[1]
    }
    await sleep(200)
  }
  throw new Error(`no ${re}`)
}
try {
  const d0 = await boot(process.argv[3])
  const exeOf = (p) => readFileSync(`/proc/${p}/cmdline`, 'utf8').split('\0')[0]
  console.log('first', process.argv[3], 'daemon runs', exeOf(d0).split('/').slice(-3).join('/'))
  if (process.argv[4] === 'own') {
    if (exeOf(d0).endsWith('/node')) {
      throw new Error('expected its own daemon')
    }
  } else if (!exeOf(d0).endsWith('/bin/node')) {
    throw new Error('daemon is not on Node')
  }
  await rpc('repo.add', { path: repo, kind: 'folder' })
  const wt = (await rpc('worktree.list', {})).worktrees[0].id
  const t = (await rpc('terminal.create', { worktree: `id:${wt}` })).terminal.handle
  await rpc('terminal.send', {
    terminal: t,
    text: 'export KEEP=x$((40+2)); echo S_$$_',
    enter: true
  })
  const sh = await read(t, /S_(\d+)_/)
  console.log('node  daemon', d0, 'shell', sh)
  if (process.argv[4] !== 'own') {
    for (const [v, sig] of [
      ['bun', 'SIGTERM'],
      ['node', 'SIGTERM'],
      ['bun', 'SIGTERM'],
      ['node', 'SIGKILL']
    ]) {
      await stop(sig)
      const d = await boot(v)
      const live = (await rpc('terminal.list', {})).terminals.find(
          (x) => x.connected !== false
        ).handle,
        k = Math.floor(Math.random() * 1e6)
      await rpc('terminal.send', { terminal: live, text: `echo "R${k}"_$KEEP"_"$$_`, enter: true })
      const now = await read(live, new RegExp(`R${k}_x42_(\\d+)`))
      console.log(`${sig} -> ${v} daemon`, d, 'same daemon', d === d0, 'shell', now, 'was', sh)
      if (d !== d0 || now !== sh) {
        throw new Error('the terminal did not survive')
      }
    }
  }
} catch (e) {
  console.log('FAIL', e.message)
  process.exitCode = 1
} finally {
  c.kill('SIGKILL')
  process.exit(process.exitCode ?? 0)
}

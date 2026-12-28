// LAB ONLY. node detect.mjs <seconds> <out.jsonl> <arm,arm,...>: when a waiting prompt is shown, and when the server answers
import { spawn, execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  rmSync,
  appendFileSync,
  existsSync
} from 'node:fs'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import { createRequire } from 'node:module'
const W = import.meta.dirname,
  C = createRequire(import.meta.url)('./client.cjs'),
  SECONDS = Number(process.argv[2]),
  OUT = process.argv[3],
  ARMS = process.argv[4].split(','),
  PROMPT = '@@P> ',
  MAC = process.platform === 'darwin',
  root = join(W, 'runs'),
  L = join(W, 'slots'),
  P = JSON.parse(readFileSync(join(L, 'orcad-runtime-fallback.json'))).pairs[0]
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const put = (o) =>
  appendFileSync(OUT, `${JSON.stringify({ job: process.env.JOB_N ?? '0', t: Date.now(), ...o })}\n`)
const sh = (file, args) => spawnSync(file, args, { encoding: 'utf8' }).stdout ?? ''
const find = (dir, name) =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((f) => f.isFile() && f.name === name)
    .map((f) => join(f.parentPath, f.name))
const node = join(
    L,
    'runtimes',
    readdirSync(join(L, 'runtimes')).find((d) => d.startsWith('node-')),
    'bin/node'
  ),
  host = find(join(L, `orcad-${P.bun}`), 'orca-terminal-host')[0]
if (!host) {
  throw new Error('no terminal host in the Bun slot')
}
const DAEMON = { N: 'Node', B: 'Bun' }

async function boot(arm) {
  const [server, daemonKind] = arm,
    base = join(root, arm),
    h = join(base, 'h'),
    u = join(base, 'u'),
    repo = join(base, 'repo')
  rmSync(base, { recursive: true, force: true, maxRetries: 5 })
  for (const d of [h, u, repo]) {
    mkdirSync(d, { recursive: true })
  }
  writeFileSync(join(h, '.bash_profile'), "PS1='@@P> '\n")
  execFileSync(
    'sh',
    [
      '-c',
      'git init -qb main && git config user.email a@b && git config user.name x && git commit -qm seed --allow-empty'
    ],
    { cwd: repo, env: { HOME: h, PATH: '/usr/bin:/bin' } }
  )
  const env = {
    HOME: h,
    USER: 'bench',
    SHELL: '/bin/bash',
    PATH: '/usr/bin:/bin',
    LANG: MAC ? 'en_US.UTF-8' : 'C.UTF-8',
    BASH_SILENCE_DEPRECATION_WARNING: '1',
    TERM: 'xterm-256color',
    ORCA_USER_DATA: u,
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1',
    ORCA_ORCAD_MANAGED_ACTIVATION_ROOT: join(base, 'act'),
    ...(server === 'B' ? { ORCA_SERVER_BUN_DAEMON: daemonKind === 'B' ? '1' : '0' } : {}),
    ...(arm.startsWith('NB')
      ? { ORCA_LAB_BUN_DAEMON: join(W, 'daemon/orca-daemon-runtime'), ORCA_TERMINAL_HOST_BIN: host }
      : {})
  }
  const cmd =
    server === 'N'
      ? [
          node,
          '--disable-wasm-trap-handler',
          '--wasm-max-mem-pages=1024',
          '--max-semi-space-size=8',
          join(L, `orcad-${P.node}`, 'orcad.js')
        ]
      : [join(L, `orcad-${P.bun}`, 'orcad')]
  let err = ''
  const c = spawn(cmd[0], [...cmd.slice(1), '--json', '--port', '0'], {
    env,
    cwd: h,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  })
  c.stderr.on('data', (d) => (err = (err + d).slice(-3000)))
  const x = { arm, c, daemon: 0, log: () => err }
  try {
    const ready = await new Promise((ok, no) => {
      let o = ''
      c.stdout.on('data', (d) => {
        o += String(d)
        const l = o.split('\n').find((q) => q.includes('orca_server_ready') && q.endsWith('}'))
        if (l) {
          ok(JSON.parse(l))
        }
      })
      c.on('exit', (k) => no(new Error(`${arm} exit ${k} ${err}`)))
      setTimeout(() => no(new Error(`${arm} boot timeout ${err}`)), 90000).unref()
    })
    x.daemon = ready.health.terminalDaemon.pid
    const args = sh('ps', ['-ww', '-o', 'args=', '-p', String(x.daemon)])
    const own = args.includes('--orca-internal-child daemon-entry')
      ? args.includes('orca-daemon-runtime')
        ? 'Bun file'
        : 'Bun server'
      : args.includes('/bin/node ') && args.includes('daemon-entry.js')
        ? 'Node'
        : 'unknown'
    if (own !== { NN: 'Node', NB: 'Bun file', BN: 'Node', BB: 'Bun server' }[arm.slice(0, 2)]) {
      throw new Error(`${arm} wants a ${DAEMON[daemonKind]} daemon, has ${own}: ${args} ${err}`)
    }
    const m = JSON.parse(readFileSync(join(u, 'orca-runtime.json'))),
      ep = m.transports.find((t) => t.kind === 'unix').endpoint
    x.rpc = (method, params = null) =>
      new Promise((ok, no) => {
        const s = createConnection(ep)
        let b = ''
        s.setTimeout(15000, () => s.destroy(new Error(`${method} timeout`)))
        s.on('error', no)
        s.on('connect', () =>
          s.write(`${JSON.stringify({ id: '1', authToken: m.authToken, method, params })}\n`)
        )
        s.on('data', (d) => {
          b += String(d)
          if (!b.endsWith('\n')) {
            return
          }
          const l = b
            .trim()
            .split('\n')
            .map((q) => JSON.parse(q))
            .find((q) => !q._keepalive)
          if (l) {
            s.destroy()
            if (l.ok) {
              ok(l.result)
            } else {
              no(new Error(method + JSON.stringify(l.error)))
            }
          }
        })
      })
    x.pair = C.pairedRuntimeConnectionFromOffer(C.decodePairingOffer(ready.pairing.url))
    await x.rpc('repo.add', { path: repo })
    const trees = (await x.rpc('worktree.list', {})).worktrees
    x.sel = `id:${trees.find((q) => (q.path ?? '').includes(repo)).id}`
    x.view = await viewer(x)
    x.t = await x.view.open((await x.rpc('terminal.create', { worktree: x.sel })).terminal.handle)
    await sleep(1500)
    const w = x.t.until(PROMPT, 20000)
    x.t.type(`PS1='@@''P> '\r`)
    await w
    return x
  } catch (e) {
    e.partial = x
    throw e
  }
}

async function viewer(x) {
  const streams = new Map()
  let up,
    next = 1
  const opened = new Promise((r) => (up = r))
  const send = (opcode, streamId, payload) =>
    mux.sendBinary(C.encodeTerminalStreamFrame({ opcode, streamId, seq: 0, payload }))
  const ack = (id, s) => {
    clearTimeout(s.timer)
    s.timer = null
    if (s.un) {
      send(13, id, C.encodeTerminalStreamJson({ bytes: s.un }))
    }
    s.un = 0
  }
  const mux = await C.subscribeRemoteRuntimeTransport(x.pair, 'terminal.multiplex', {}, 20000, {
    onResponse: () => up(),
    onError: (e) => put({ ev: 'mux-error', arm: x.arm, err: e.message }),
    onClose: () => {},
    onBinary: (b) => {
      const f = C.decodeTerminalStreamFrame(b),
        s = f && streams.get(f.streamId)
      if (!s) {
        return
      }
      if (f.opcode === 1 || f.opcode === 15) {
        s.bytes += f.payload.length
        s.on?.(f.payload)
        s.un += f.payload.length
        if (s.un > 192 * 1024) {
          ack(f.streamId, s)
        } else {
          s.timer ??= setTimeout(() => ack(f.streamId, s), 4)
        }
      } else if (f.opcode === 4) {
        s.snap()
      }
    }
  })
  await opened
  return {
    close: () => mux.close?.(),
    open: async (handle) => {
      const id = next++,
        s = { un: 0, timer: null, bytes: 0, handle },
        snapped = new Promise((r) => (s.snap = r))
      streams.set(id, s)
      send(
        9,
        0,
        C.encodeTerminalStreamJson({
          terminal: handle,
          streamId: id,
          client: { id: 'bench', type: 'desktop' },
          viewport: { cols: 120, rows: 40 },
          capabilities: { ackOutput: 1 }
        })
      )
      await Promise.race([snapped, sleep(5000)])
      s.type = (t) => send(7, id, C.encodeTerminalStreamText(t))
      s.until = (needle, ms) => {
        const t0 = performance.now()
        return new Promise((ok, no) => {
          let tail = ''
          const k = setTimeout(() => {
            s.on = null
            no(new Error('not seen'))
          }, ms)
          s.on = (p) => {
            tail = (tail + Buffer.from(p).toString('latin1')).slice(-600 - p.length)
            if (tail.includes(needle)) {
              clearTimeout(k)
              s.on = null
              ok(performance.now() - t0)
            }
          }
        })
      }
      return s
    }
  }
}

const stop = async (x) => {
  try {
    x.view?.close()
  } catch {}
  for (const pid of [x.c.pid, x.daemon]) {
    if (pid > 1) {
      try {
        process.kill(pid, 'SIGTERM')
      } catch {}
    }
  }
  await sleep(700)
  if (x.c.exitCode === null && x.c.signalCode === null) {
    x.c.kill('SIGKILL')
  }
  // Everything of this arm carries its folder in its arguments.
  spawnSync('pkill', ['-9', '-f', `${join(root, x.arm)}/`])
  await sleep(200)
}

const DIALOGS = [
  [
    'Do you trust the files in this folder?',
    '1. Yes, proceed',
    '2. No, exit',
    'Press enter to continue'
  ],
  ['Update available! 0.157.0 -> 0.158.0', '1. Update now', '2. Skip', 'Press enter to continue']
]
DIALOGS.forEach((d, i) => writeFileSync(join(W, `dialog-${i}.txt`), `${d.join('\n')}\n`))
let n = 0
const run = async (t, cmd) => {
  const m = `Q${++n}Z`,
    w = t.until(m, 60000)
  t.type(`${cmd}; echo Q""${n}Z\r`)
  await w
  await sleep(150)
}
// All times on this client's clock, from the moment the wait is sent.
const detect = async (x, i, delay) => {
  const s = await x.view.open((await x.rpc('terminal.create', { worktree: x.sel })).terminal.handle)
  await run(s, `cat ${join(W, 'agent-200000.txt')}`)
  const sent = performance.now(),
    w = x
      .rpc('terminal.wait', { terminal: s.handle, for: 'tui-idle', timeoutMs: 14000 })
      .then((r) => [performance.now() - sent, r.wait.blockedReason ?? `none:${r.wait.satisfied}`])
      .catch((e) => [performance.now() - sent, e.message])
  await sleep(delay)
  const tag = `D${++n}Z`,
    seen = s.until(tag, 30000),
    typed = performance.now() - sent
  s.type(
    `clear; cat ${join(W, 'agent-60000.txt')} ${join(W, `dialog-${i % 2}.txt`)}; printf %s ${tag.slice(0, 2)}""${tag.slice(2)}; read -r x\r`
  )
  await seen
  const shown = performance.now() - sent,
    [answered, why] = await w
  s.type('\r')
  await sleep(100)
  await x.rpc('terminal.close', { terminal: s.handle }).catch(() => {})
  return { typed, shown, answered, why }
}
const began = Date.now(),
  spent = () => (Date.now() - began) / 1000
let bad = 0
while (spent() < SECONDS && bad < 6) {
  for (const arm of ARMS.map((a) => [Math.random(), a])
    .sort((a, b) => a[0] - b[0])
    .map((q) => q[1])) {
    let x
    try {
      x = await boot(arm)
      for (let i = 0; i < 2; i++) {
        await run(x.t, `cat ${join(W, 'agent.txt')}`)
      }
      await sleep(3000)
      for (let i = 0; i < 10; i++) {
        const fixed = i % 2 === 0,
          r = await detect(x, i, fixed ? 500 : 100 + Math.random() * 1900)
        put({ ev: 'detect', arm, fixed, ...r })
      }
    } catch (e) {
      bad++
      x ??= e.partial
      put({ ev: 'failed', arm, err: String(e.stack).slice(0, 1500) })
      console.log('FAILED', arm, e.message.slice(0, 600))
    }
    if (x) {
      await stop(x)
    }
  }
  console.log(Math.round(spent()), 's')
}
process.exit(bad >= 6 ? 1 : 0)

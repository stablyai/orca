// LAB ONLY. node servers.mjs <seconds> <out.jsonl> <full|old>: RULE.md, part 2. Every press keeps its flood, foreground group and step times
import { spawn, execFileSync, spawnSync } from 'node:child_process'
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  rmSync,
  appendFileSync
} from 'node:fs'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import { createRequire } from 'node:module'
const W = import.meta.dirname,
  C = createRequire(import.meta.url)('./client.cjs'),
  SECONDS = Number(process.argv[2]),
  OUT = process.argv[3],
  MODE = process.argv[4],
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
    repo = join(base, 'repo'),
    hops = join(base, 'hops')
  rmSync(base, { recursive: true, force: true, maxRetries: 5 })
  for (const d of [h, u, repo]) {
    mkdirSync(d, { recursive: true })
  }
  writeFileSync(hops, '')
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
    ...(arm.endsWith('-') ? {} : { ORCA_LAB_HOPS: hops }),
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
  const x = { arm, c, hops, daemon: 0, log: () => err }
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

const lines = (x) =>
  readFileSync(x.hops, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((l) => JSON.parse(l))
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

const terminal = async (x) => {
  const t = await x.view.open((await x.rpc('terminal.create', { worktree: x.sel })).terminal.handle)
  await sleep(1200)
  const w = t.until(PROMPT, 20000)
  t.type(`PS1='@@''P> '\r`)
  await w
  return t
}
// A Ctrl+C at an idle prompt is logged with the shell's pid.
const learnShell = async (x, t) => {
  writeFileSync(x.hops, '')
  t.type('\x03')
  for (let i = 0; i < 40 && !t.shell; i++) {
    await sleep(50)
    t.shell = lines(x).findLast((l) => l.hop === 'host-wrote')?.pid
  }
  if (!t.shell) {
    throw new Error(`${x.arm}: no line from the terminal host`)
  }
}
const foreground = (t) => Number(sh('ps', ['-o', 'tpgid=', '-p', String(t.shell)]).trim())
const snapshot = (x, t) => ({
  ps: sh('ps', ['-axww', '-o', 'pid,ppid,pgid,tpgid,stat,tty,args'])
    .split('\n')
    .filter((l) => l.trim().split(/\s+/).slice(0, 4).includes(String(t.shell))),
  stty: (() => {
    const tty = sh('ps', ['-o', 'tty=', '-p', String(t.shell)]).trim()
    return sh('stty', [MAC ? '-f' : '-F', join('/dev', tty), '-a'])
  })(),
  bytes: t.bytes,
  steps: lines(x).slice(-20)
})
async function press(x, t, { wait, limit, fill, note }) {
  t.type('yes 1234567890123456789\r')
  await sleep(wait - 100)
  await fill?.(t)
  const b = t.bytes
  await sleep(100)
  const row = {
    ev: 'press',
    arm: x.arm,
    ...note,
    flood: t.bytes - b,
    group: foreground(t),
    shell: t.shell
  }
  writeFileSync(x.hops, '')
  const w = t.until(PROMPT, limit),
    sent = Date.now()
  t.type('\x03')
  row.ms = await w.then((v) => +v.toFixed(1)).catch(() => null)
  await sleep(100)
  row.steps = lines(x)
    .slice(0, 12)
    .map((l) => [l.hop, l.t - sent, l.queued ? 1 : 0])
  if (row.ms === null) {
    const c = t.bytes
    await sleep(300)
    row.stillFlooding = t.bytes - c
    row.groupAfter = foreground(t)
    row.first = snapshot(x, t)
    for (const again of [1, 2]) {
      const v = t.until(PROMPT, 5000)
      t.type('\x03')
      if (await v.catch(() => null)) {
        row.stoppedBy = `press ${again + 1}`
        break
      }
    }
    row.last = snapshot(x, t)
    if (!row.stoppedBy && row.groupAfter > 1 && row.groupAfter !== t.shell) {
      const v = t.until(PROMPT, 5000)
      process.kill(-row.groupAfter, 'SIGINT')
      row.stoppedBy = (await v.catch(() => null)) ? 'signal' : 'nothing'
    }
    console.log('IGNORED', x.arm, JSON.stringify(note), row.stoppedBy)
  }
  put(row)
  return row
}
const LINE = 'abcdefghijklmno\r'
const FILLS = {
  empty: null,
  paste: async (t) => {
    t.type(LINE.repeat(512))
    await sleep(300)
  },
  full: async (t) => {
    for (let i = 0; i < 64; i++) {
      t.type(LINE.repeat(16))
      await sleep(5)
    }
    await sleep(300)
  }
}
const NUMBERS = join(W, 'numbers.txt'),
  COLOUR = join(W, 'colour.txt'),
  AGENT = join(W, 'agent.txt')
let n = 0
const run = async (t, cmd) => {
  const m = `Q${++n}Z`,
    w = t.until(m, 60000)
  t.type(`${cmd}; echo Q""${n}Z\r`)
  await w
  await sleep(150)
}
// What the measurement's round did to these two terminals before its Ctrl+C presses.
const oldWork = async (x) => {
  for (let i = 0; i < 2; i++) {
    await run(x.t, `head -c 11000000 ${NUMBERS}`)
    await run(x.t, `cat ${AGENT}`)
  }
  await run(x.t, `cat ${NUMBERS}`)
  for (const f of [COLOUR, AGENT]) {
    for (let i = 0; i < 9; i++) {
      await run(x.t, `cat ${f}`)
    }
  }
  await type2(x, 20)
  await press(x, x.t, {
    wait: 900,
    limit: 60000,
    note: { case: 'typing', round },
    fill: () => type2(x, 80)
  })
}
const type2 = async (x, keys) => {
  x.t2.type('cat >/dev/null\r')
  await sleep(300)
  for (let i = 0; i < keys; i++) {
    const ch = String.fromCharCode(97 + (i % 26)),
      w = x.t2.until(ch, 10000)
    x.t2.type(ch)
    await w
    await sleep(20 + Math.random() * 10)
  }
  const w = x.t2.until(PROMPT, 10000)
  x.t2.type('\x03')
  await w
}
const shuffled = (a) =>
  a
    .map((v) => [Math.random(), v])
    .sort((p, q) => p[0] - q[0])
    .map((p) => p[1])
if (MODE === 'old') {
  writeFileSync(NUMBERS, Array.from({ length: 6500000 }, (_, i) => `${i + 1}\n`).join(''))
  writeFileSync(
    COLOUR,
    Array.from(
      { length: 100000 },
      (_, i) => `\x1b[3${i % 8}mline ${i}\x1b[0m \x1b[1mbold\x1b[0m some text here\n`
    ).join('')
  )
}
const began = Date.now(),
  spent = () => (Date.now() - began) / 1000,
  total = {}
const tally = (r) => {
  const k = (total[`${r.arm} ${r.case}`] ??= { presses: 0, noFlood: 0, ignored: 0 })
  k.presses++
  k.noFlood += !r.flood
  k.ignored += r.ms === null
}
let bad = 0,
  round = 0
put({ ev: 'start', mode: MODE })
while (spent() < SECONDS && bad < 6) {
  round++
  // Three servers at once, as in the measurement. The failing pairing is in every round.
  const arms = MODE === 'old' ? ['BN', 'NN', round % 2 ? 'NB' : 'BB'] : ['NN', 'BN', 'NB', 'BB'],
    up = []
  try {
    if (MODE === 'full') {
      for (const arm of shuffled(arms)) {
        const x = await boot(arm)
        up.push(x)
        for (const c of shuffled(Object.keys(FILLS))) {
          const t = await terminal(x)
          await learnShell(x, t)
          tally(
            await press(x, t, { wait: 500, limit: 10000, fill: FILLS[c], note: { case: c, round } })
          )
          await x.rpc('terminal.close', { terminal: t.handle }).catch(() => {})
        }
        await stop(x)
        up.pop()
      }
    } else {
      for (const arm of shuffled(arms)) {
        const x = await boot(arm)
        up.push(x)
        x.t2 = await terminal(x)
        await learnShell(x, x.t)
      }
      await sleep(5000)
      for (const x of shuffled(up)) {
        await oldWork(x)
      }
      for (let set = 0; set < 10; set++) {
        for (const x of shuffled(up)) {
          if (set) {
            await run(x.t, `cat ${NUMBERS}`)
          }
          for (let i = 0; i < 18; i++) {
            const r = await press(x, x.t, {
              wait: 600 + Math.random() * 300,
              limit: 10000,
              note: { case: 'old', round, set, i }
            })
            tally(r)
            if (r.ms === null) {
              throw new Error('ignored a press, new servers')
            }
          }
        }
      }
    }
  } catch (e) {
    bad += !e.message.startsWith('ignored')
    if (e.partial) {
      up.push(e.partial)
    }
    put({ ev: 'failed-round', round, err: String(e.stack).slice(0, 1500) })
    console.log('ROUND FAILED', round, e.message.slice(0, 600))
  }
  for (const x of up) {
    await stop(x)
  }
  console.log(Math.round(spent()), JSON.stringify(total))
}
put({ ev: 'end', total, seconds: Math.round(spent()), bad })
process.exit(bad >= 6 ? 1 : 0)

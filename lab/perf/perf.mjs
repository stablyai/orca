// LAB ONLY. node perf.mjs <rounds> <out.jsonl> <arm,arm,...>   every round starts every server afresh, then goes through the work in several passes
import { spawn, execFileSync } from 'node:child_process'
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
  rmSync,
  appendFileSync
} from 'node:fs'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import { createRequire } from 'node:module'
const W = import.meta.dirname,
  C = createRequire(import.meta.url)('./client.cjs')
const ROUNDS = Number(process.argv[2]),
  OUT = process.argv[3],
  V = process.argv[4].split(',')
// One read per call: footprint, its peak and resident size in bytes, CPU in ms.
const usage = (...pids) =>
  execFileSync(join(W, 'usage'), pids.map(String), { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((l) => l.split(' ').map(Number))
const childrenOf = (pid) => {
  const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' })
    .trim()
    .split('\n')
    .map((l) => l.trim().split(/\s+/).map(Number))
  const found = [pid]
  for (const p of found) {
    found.push(...rows.filter((q) => q[1] === p).map((q) => q[0]))
  }
  return found
}
const ARMS = {
  nodeA: { slot: 'bun', node: true },
  nodeB: { slot: 'bun', node: true },
  nodeC: { slot: 'bun', node: true },
  bun: { slot: 'bun' }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  root = join(W, 'runs/perf'),
  S = {}
rmSync(root, { recursive: true, force: true })
async function boot(v, only) {
  const h = join(root, v, 'h'),
    u = join(root, v, 'u'),
    repo = join(root, v, 'repo')
  const first = !existsSync(repo)
  for (const d of [h, u, repo]) {
    mkdirSync(d, { recursive: true })
  }
  writeFileSync(join(h, '.bash_profile'), "PS1='@@P> '\n")
  writeFileSync(join(repo, 'a.txt'), 'x\n')
  if (first) {
    execFileSync(
      'sh',
      [
        '-c',
        'git init -qb main && git config user.email a@b && git config user.name x && git add -A && git commit -qm seed'
      ],
      { cwd: repo, env: { HOME: h, PATH: '/usr/bin:/bin' } }
    )
  }
  const A = ARMS[v],
    L = join(W, 'slots', A.slot),
    P = JSON.parse(readFileSync(join(L, 'orcad-runtime-fallback.json'))).pairs[0],
    node = join(
      L,
      'runtimes',
      readdirSync(join(L, 'runtimes')).find((d) => d.startsWith('node-')),
      'bin/node'
    )
  const env = {
    HOME: h,
    USER: 'bench',
    SHELL: '/bin/bash',
    PATH: '/usr/bin:/bin',
    LANG: 'en_US.UTF-8',
    BASH_SILENCE_DEPRECATION_WARNING: '1',
    TERM: 'xterm-256color',
    ORCA_USER_DATA: u,
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1',
    ORCA_ORCAD_MANAGED_ACTIVATION_ROOT: join(root, v, 'act'),
    ...A.env
  }
  const cmd = A.node
    ? [
        node,
        '--disable-wasm-trap-handler',
        '--wasm-max-mem-pages=1024',
        '--max-semi-space-size=8',
        join(L, `orcad-${P.node}`, 'orcad.js')
      ]
    : [join(L, `orcad-${P.bun}`, 'orcad')]
  let err = ''
  const t0 = performance.now()
  const c = spawn(cmd[0], [...cmd.slice(1), '--json', '--port', '0'], {
    env,
    cwd: h,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  })
  c.stderr.on('data', (d) => (err = (err + d).slice(-3000)))
  const ready = await new Promise((ok, no) => {
    let o = ''
    c.stdout.on('data', (d) => {
      o += String(d)
      const l = o.split('\n').find((x) => x.includes('orca_server_ready') && x.endsWith('}'))
      if (l) {
        ok(JSON.parse(l))
      }
    })
    c.on('exit', (k) => no(new Error(`${v} exit ${k} ${err}`)))
    setTimeout(() => no(new Error(`${v} boot timeout ${err}`)), 90000).unref()
  })
  const start = performance.now() - t0
  if (only) {
    const gone = new Promise((r) => c.once('exit', r))
    c.removeAllListeners('exit')
    const gone2 = new Promise((r) => c.once('exit', r))
    c.kill('SIGTERM')
    await Promise.race([gone, gone2, sleep(15000)])
    return start
  }
  const m = JSON.parse(readFileSync(join(u, 'orca-runtime.json'))),
    ep = m.transports.find((t) => t.kind === 'unix').endpoint
  const rpc = (method, params = null) =>
    new Promise((ok, no) => {
      const s = createConnection(ep)
      let b = ''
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
          .map((x) => JSON.parse(x))
          .find((x) => !x._keepalive)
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
  const pair = C.pairedRuntimeConnectionFromOffer(C.decodePairingOffer(ready.pairing.url)),
    daemon = ready.health.terminalDaemon.pid
  const exe = execFileSync('/bin/ps', ['-ww', '-o', 'args=', '-p', String(daemon)], {
    encoding: 'utf8'
  })
  if (!exe.includes('/bin/node ') || !exe.includes('daemon-entry.js')) {
    throw new Error(`${v} daemon is not on Node: ${exe}`)
  }
  const x = (S[v] = {
    v,
    start,
    fr: {},
    daemon,
    c,
    rpc,
    pair,
    cpu: () => usage(c.pid, daemon).map((u) => u[3]),
    mem: () => {
      const all = usage(...new Set([c.pid, daemon, ...childrenOf(c.pid), ...childrenOf(daemon)]))
      const sum = (i) => all.reduce((t, u) => t + u[i], 0) / 1e6
      return {
        a: [all[0][0] / 1e6],
        peak: all[0][1] / 1e6,
        rss: all[0][2] / 1e6,
        tree: sum(0),
        treeRss: sum(2)
      }
    }
  })
  await rpc('repo.add', { path: repo })
  x.sel = `id:${(await rpc('worktree.list', {})).worktrees.find((q) => (q.path ?? '').includes(repo)).id}`
  const streams = new Map()
  let up
  const opened = new Promise((r) => (up = r))
  let next = 1
  const ack = (id, s) => {
    clearTimeout(s.t)
    s.t = null
    if (s.un) {
      x.mux.sendBinary(
        C.encodeTerminalStreamFrame({
          opcode: 13,
          streamId: id,
          seq: 0,
          payload: C.encodeTerminalStreamJson({ bytes: s.un })
        })
      )
    }
    s.un = 0
  }
  x.mux = await C.subscribeRemoteRuntimeTransport(pair, 'terminal.multiplex', {}, 20000, {
    onResponse: () => up(),
    onError: (e) => console.error(v, 'mux', e.message),
    onClose: () => {},
    onBinary: (b) => {
      const f = C.decodeTerminalStreamFrame(b),
        s = f && streams.get(f.streamId)
      if (f) {
        const k = `${f.streamId}:${f.opcode}`,
          q = (x.fr[k] ??= [0, 0])
        q[0]++
        q[1] += f.payload.length
      }
      if (!s) {
        return
      }
      if (f.opcode === 1 || f.opcode === 15) {
        s.on?.(f.payload)
        s.un += f.payload.length
        if (s.un > 192 * 1024) {
          ack(f.streamId, s)
        } else {
          s.t ??= setTimeout(() => ack(f.streamId, s), 4)
        }
      } else if (f.opcode === 4) {
        s.snap()
      }
    }
  })
  await opened
  x.term = async (title) => {
    void title
    const terminal = (await rpc('terminal.create', { worktree: x.sel })).terminal.handle,
      id = next++,
      s = { un: 0, t: null },
      snapped = new Promise((r) => (s.snap = r))
    streams.set(id, s)
    x.mux.sendBinary(
      C.encodeTerminalStreamFrame({
        opcode: 9,
        streamId: 0,
        seq: 0,
        payload: C.encodeTerminalStreamJson({
          terminal,
          streamId: id,
          client: { id: 'bench', type: 'desktop' },
          viewport: { cols: 120, rows: 40 },
          capabilities: { ackOutput: 1 }
        })
      })
    )
    await Promise.race([snapped, sleep(5000)])
    s.type = (t) =>
      x.mux.sendBinary(
        C.encodeTerminalStreamFrame({
          opcode: 7,
          streamId: id,
          seq: 0,
          payload: C.encodeTerminalStreamText(t)
        })
      )
    s.handle = terminal
    s.until = (needle, ms = 60000) => {
      const t0 = performance.now()
      return new Promise((ok, no) => {
        let tail = ''
        const k = setTimeout(() => {
          s.on = null
          no(new Error(`no ${JSON.stringify(needle)}; tail ${JSON.stringify(tail.slice(-120))}`))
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
  x.t1 = await x.term()
  x.t2 = await x.term()
  await sleep(1500)
  for (const t of [x.t1, x.t2]) {
    const w = t.until(PROMPT)
    t.type(`PS1='@@''P> '\r`)
    await w
  }
  return x
}
const PROMPT = '@@P> '
let n = 0
const run = async (t, cmd) => {
  const m = `Q${++n}Z`,
    w = t.until(m)
  t.type(`${cmd}; echo Q""${n}Z\r`)
  const ms = await w
  await sleep(150)
  return ms
}
const recover = async (x) => {
  for (const t of [x.t1, x.t2]) {
    for (let i = 0; i < 5; i++) {
      t.type('\x03')
      try {
        await run(t, 'true')
        break
      } catch {}
    }
  }
}
const flood = async (x) => {
  x.t1.type('yes 1234567890123456789\r')
  await sleep(250 + Math.random() * 250)
}
const stopFlood = async (x) => {
  const w = x.t1.until(PROMPT)
  x.t1.type('\x03')
  return await w
}
const typing = async (s, keys) => {
  s.type('cat >/dev/null\r')
  await sleep(300)
  const a = []
  for (let i = 0; i < keys; i++) {
    const ch = String.fromCharCode(97 + (i % 26)),
      w = s.until(ch, 10000),
      t = performance.now()
    s.type(ch)
    await w
    a.push(+(performance.now() - t).toFixed(2))
    await sleep(20 + Math.random() * 10)
  }
  const w = s.until(PROMPT)
  s.type('\x03')
  await w
  return a
}
const AGENT = join(W, 'agent.txt'),
  NUMBERS = join(W, 'numbers.txt'),
  COLOUR = join(W, 'colour.txt')
writeFileSync(NUMBERS, Array.from({ length: 1400000 }, (_, i) => `${i + 1}\n`).join(''))
writeFileSync(
  COLOUR,
  Array.from(
    { length: 100000 },
    (_, i) => `\x1b[3${i % 8}mline ${i}\x1b[0m \x1b[1mbold\x1b[0m some text here\n`
  ).join('')
)
const repeat = async (times, f) => {
  const a = []
  for (let i = 0; i < times; i++) {
    a.push(await f())
  }
  return a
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
// In files, so the typed command's echo never contains a dialog's words.
DIALOGS.forEach((d, i) => writeFileSync(join(W, `dialog-${i}.txt`), `${d.join('\n')}\n`))
const OPS = {
  output10: async (x) => ({ a: [await run(x.t1, `cat ${NUMBERS}`)] }),
  colour: async (x) => ({ a: await repeat(3, () => run(x.t1, `cat ${COLOUR}`)) }),
  agent: async (x) => ({ a: await repeat(3, () => run(x.t1, `cat ${AGENT}`)) }),
  typingFlood: async (x) => {
    await flood(x)
    const a = await typing(x.t2, 25)
    await stopFlood(x)
    return { a }
  },
  ctrlC: async (x) => {
    const a = []
    for (let i = 0; i < 8; i++) {
      await flood(x)
      a.push(+(await stopFlood(x)).toFixed(2))
      await sleep(100)
    }
    return { a }
  }
}
const ONCE = {
  // Not judged: a real server has been running for days, so Node's compiler gets to warm up first.
  warm: async (x) => {
    for (let i = 0; i < 2; i++) {
      await run(x.t1, `cat ${NUMBERS}`)
      await run(x.t1, `cat ${AGENT}`)
    }
    return { a: await typing(x.t2, 10) }
  },
  typingQuiet: async (x) => ({ a: await typing(x.t2, 20) }),
  // The server looks at a waiting terminal every 2 s from the moment the wait arrives. `a` is how late its answer is after that look.
  detect: async (x) => {
    const a = [],
      shown = [],
      why = []
    for (let i = 0; i < 2; i++) {
      const s = await x.term(`W${i}`)
      await run(s, `cat ${join(W, 'agent-200000.txt')}`)
      const sent = performance.now()
      const w = x
        .rpc('terminal.wait', { terminal: s.handle, for: 'tui-idle', timeoutMs: 15000 })
        .then(
          (r) => [performance.now(), r.wait],
          (e) => [performance.now(), { err: e.message }]
        )
      // Registered before anything is typed; otherwise the answer can come from the command's echo.
      await sleep(500)
      const tag = `D${++n}Z`,
        seen = s.until(tag),
        typed = performance.now()
      s.type(
        `clear; cat ${join(W, 'agent-60000.txt')} ${join(W, `dialog-${i % 2}.txt`)}; printf %s ${tag.slice(0, 2)}""${tag.slice(2)}; read -r x\r`
      )
      await seen
      shown.push(+(performance.now() - typed).toFixed(1))
      const [at, r] = await w
      a.push(+(((at - sent + 1000) % 2000) - 1000).toFixed(1))
      why.push(r.err ?? r.blockedReason ?? `none:${r.satisfied}`)
      s.type('\r')
      await sleep(100)
      await x.rpc('terminal.close', { terminal: s.handle }).catch(() => {})
    }
    return { a, shown, why }
  }
}
const put = (o) =>
  appendFileSync(OUT, `${JSON.stringify({ job: process.env.JOB_N ?? '0', ...o })}\n`)
const permutations = (a) =>
  a.length < 2 ? [a] : a.flatMap((x, i) => permutations(a.toSpliced(i, 1)).map((q) => [x, ...q]))
const shuffle = (a) => {
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[a[i], a[j]] = [a[j], a[i]]
  }
  return a
}
// Every order once per six rounds, in random sequence, kept apart for each operation.
const decks = {}
const orderFor = (op) => {
  const deck = (decks[op] ??= [])
  if (!deck.length) {
    deck.push(...shuffle(permutations(V)))
  }
  return deck.pop()
}
const reap = async () => {
  for (const s of Object.values(S)) {
    try {
      s.mux?.close?.()
      process.kill(s.c.pid, 'SIGTERM')
    } catch {}
  }
  await sleep(1500)
  try {
    // The daemon and its hosts carry the profile's path in their arguments.
    execFileSync('/usr/bin/pkill', ['-9', '-f', `${root}/`])
  } catch {}
  await sleep(500)
  for (const k of Object.keys(S)) {
    delete S[k]
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
// Restarts on a real host find Node's compile cache filled, so fill it before anything counts.
for (const v of V) {
  await boot(v, true)
  await boot(v, true)
}
await reap()
{
  const L = join(W, 'slots/bun'),
    P = JSON.parse(readFileSync(join(L, 'orcad-runtime-fallback.json'))).pairs[0],
    files = readdirSync(join(L, `orcad-${P.node}`, '.orcad-compile-cache'), { recursive: true })
  console.log('compile cache files', files.length)
  if (files.length < 3) {
    throw new Error('the Node server has no compile cache')
  }
}
let code = 0,
  r = 0,
  bad = 0
for (; r < ROUNDS && !code; r++) {
  const began = Date.now()
  try {
    const startOrder = orderFor('start')
    for (const v of startOrder) {
      const first = await boot(v, true)
      await sleep(300)
      const x = await boot(v)
      put({ r, op: 'startFirst', v, a: [first], order: startOrder })
      put({ r, op: 'startAgain', v, a: [x.start], order: startOrder })
    }
    await sleep(+(process.env.SETTLE_MS ?? 25000))
    const idleOrder = orderFor('idle')
    for (const v of idleOrder) {
      put({ r, op: 'idle', v, ...S[v].mem(), order: idleOrder })
    }
    const step = async (op, f, p) => {
      const order = orderFor(op)
      for (const v of order) {
        const x = S[v],
          c0 = x.cpu(),
          t0 = performance.now()
        let res
        try {
          res = await f(x)
        } catch (e) {
          res = { err: e.message.slice(0, 300) }
          await recover(x)
        }
        await sleep(150)
        const c1 = x.cpu()
        put({
          r,
          p,
          op,
          v,
          ...res,
          order,
          cpu: c1[0] - c0[0],
          dcpu: c1[1] - c0[1],
          ms: Math.round(performance.now() - t0)
        })
      }
    }
    await step('warm', ONCE.warm, 0)
    // Six passes, so each operation meets every order of the servers once in a round.
    for (let p = 0; p < 6; p++) {
      for (const [op, f] of shuffle(Object.entries(OPS))) {
        await step(op, f, p)
      }
    }
    await step('typingQuiet', ONCE.typingQuiet, 0)
    await step('detect', ONCE.detect, 0)
    const afterOrder = orderFor('after')
    for (const v of afterOrder) {
      put({ r, op: 'after', v, ...S[v].mem(), order: afterOrder })
    }
  } catch (e) {
    console.log('ROUND FAILED', r, e.stack)
    put({ r, op: 'round', v: 'all', err: e.message.slice(0, 300) })
    if (++bad > 3) {
      code = 1
    }
  }
  await reap()
  console.log('round', r, 'took', Math.round((Date.now() - began) / 1000), 's')
}
console.log('rounds', r)
process.exit(code)

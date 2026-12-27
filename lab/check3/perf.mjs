// LAB ONLY. node perf.mjs <rounds> <out.jsonl>   every round starts every server afresh; see CHECK.md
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
import { cpus } from 'node:os'
const W = import.meta.dirname,
  C = createRequire(import.meta.url)('./client.cjs')
const ROUNDS = +process.argv[2],
  OUT = process.argv[3],
  V = ['nodeNew', 'bunNew', 'nodeOld', 'bunOld'],
  CORES = process.env.SERVER_CORES ?? '0-2'
const ARMS = {
  nodeNew: { slot: 'new', node: true },
  bunNew: { slot: 'new' },
  nodeOld: { slot: 'old', node: true },
  bunOld: { slot: 'old' }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  root = join(W, 'runs/perf'),
  S = {}
rmSync(root, { recursive: true, force: true })
let FOLDER = {}
const read = (f) => {
  try {
    return readFileSync(f, 'utf8')
  } catch {
    return ''
  }
}
const tree = (roots) => {
  const all = new Set(roots)
  for (const p of all) {
    for (const t of existsSync(`/proc/${p}/task`) ? readdirSync(`/proc/${p}/task`) : []) {
      for (const k of read(`/proc/${p}/task/${t}/children`).split(' ').filter(Boolean)) {
        all.add(+k)
      }
    }
  }
  return [...all]
}
const kb = (m, name) => +(new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(m)?.[1] ?? 0)
// Study 1's two numbers for the server process, then the server with every process under it.
const memory = (pid, daemon) => {
  const m = readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'),
    all = tree([pid, daemon]).map((p) => (p === pid ? m : read(`/proc/${p}/smaps_rollup`)))
  return {
    priv: kb(m, 'Private_Dirty') / 1000,
    rss: kb(m, 'Rss') / 1000,
    sum: all.reduce((a, x) => a + kb(x, 'Rss'), 0) / 1000,
    anon: all.reduce((a, x) => a + kb(x, 'Anonymous'), 0) / 1000,
    procs: all.length
  }
}
// File pages are shared between processes, so each file counts once, at its largest.
const filesOnce = (pids) => {
  const most = new Map()
  for (const p of pids) {
    const mine = new Map()
    let name = ''
    for (const l of read(`/proc/${p}/smaps`).split('\n')) {
      const head = /^[0-9a-f]+-[0-9a-f]+ \S+ \S+ \S+ \d+ *(.*)$/.exec(l)
      if (head) {
        name = head[1] || 'none'
      } else if (l.startsWith('Rss:') || l.startsWith('Anonymous:')) {
        const k = +l.split(/\s+/)[1] * (l.startsWith('Rss:') ? 1 : -1)
        mine.set(name, (mine.get(name) ?? 0) + k)
      }
    }
    for (const [f, k] of mine) {
      most.set(f, Math.max(most.get(f) ?? 0, k))
    }
  }
  return [...most.values()].reduce((a, k) => a + k, 0) / 1000
}
const memoryRow = (x) => {
  const m = x.mem()
  return { a: [m.priv], ...m, tree: m.anon + x.files() }
}
async function boot(v, only) {
  const base = join(root, FOLDER[v]),
    h = join(base, 'h'),
    u = join(base, 'u'),
    repo = join(base, 'repo')
  const first = !existsSync(repo)
  for (const d of [h, u, repo]) {
    mkdirSync(d, { recursive: true })
  }
  writeFileSync(join(h, '.bashrc'), "PS1='@@P> '\n")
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
    LANG: 'C.UTF-8',
    TERM: 'xterm-256color',
    ORCA_USER_DATA: u,
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1',
    ORCA_ORCAD_MANAGED_ACTIVATION_ROOT: join(base, 'act'),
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
  const at = Date.now(),
    t0 = performance.now()
  const c = spawn('taskset', ['-c', CORES, ...cmd, '--json', '--port', '0'], {
    env,
    cwd: h,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true
  })
  c.stderr.on('data', (d) => (err = (err + d).slice(-3000)))
  const ready = await new Promise((ok, no) => {
    let o = ''
    c.stdout.on('data', (d) => {
      o += d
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
        b += d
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
  const exe = readFileSync(`/proc/${daemon}/cmdline`, 'utf8').split('\0')[0]
  if (!exe.endsWith('/bin/node')) {
    throw new Error(`${v} daemon is not on Node: ${exe}`)
  }
  const stat = (p) => {
    const f = readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1].split(' ')
    return (+f[11] + +f[12]) * 10
  }
  const core = (p) => +readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1].split(' ')[36]
  const x = (S[v] = {
    v,
    start,
    fr: {},
    daemon,
    c,
    rpc,
    pair,
    cpu: () => [stat(c.pid), stat(daemon)],
    mem: () => memory(c.pid, daemon),
    files: () => filesOnce(tree([c.pid, daemon])),
    note: { port: +new URL(pair.endpoint).port, folder: FOLDER[v], at },
    core: () => core(c.pid)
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
  x.t1.type('seq 1 999999999\r')
  await sleep(600 + Math.random() * 300)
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
const AGENT = join(W, 'agent.txt')
const OPS = {
  // Not judged: a real server has been running for days, so Node's compiler gets to warm up first.
  warm: async (x) => {
    for (let i = 0; i < 2; i++) {
      await run(x.t1, 'seq 1 1500000')
      await run(x.t1, `cat ${AGENT}`)
    }
    return { a: await typing(x.t2, 10) }
  },
  output50: async (x) => ({ a: [await run(x.t1, 'seq 1 6500000')] }),
  colour: async (x) => {
    const a = []
    for (let i = 0; i < 3; i++) {
      a.push(
        await run(
          x.t1,
          `awk 'BEGIN{for(i=0;i<100000;i++)printf "\\033[3%dmline %d\\033[0m \\033[1mbold\\033[0m some text here\\n",i%8,i}'`
        )
      )
    }
    return { a }
  },
  agent: async (x) => ({ a: [await run(x.t1, `cat ${AGENT}`)] }),
  typingQuiet: async (x) => ({ a: await typing(x.t2, 20) }),
  typingFlood: async (x) => {
    await flood(x)
    const a = await typing(x.t2, 80)
    await stopFlood(x)
    return { a }
  },
  ctrlC: async (x) => {
    const a = []
    for (let i = 0; i < 18; i++) {
      await flood(x)
      a.push(+(await stopFlood(x)).toFixed(2))
      await sleep(100)
    }
    return { a }
  },
  // From the dialog reaching this client to the server answering a waiting `terminal.wait` with its reason.
  detect: async (x) => {
    const a = [],
      why = [],
      early = [],
      stamp = join(root, 'stamp')
    for (let i = 0; i < 2; i++) {
      const s = await x.term()
      await run(s, `cat ${join(W, 'agent-200k.txt')}`)
      rmSync(stamp, { force: true })
      const w = x
        .rpc('terminal.wait', { terminal: s.handle, for: 'tui-idle', timeoutMs: 15000 })
        .then(
          (r) => [performance.now(), Date.now(), r.wait],
          (e) => [performance.now(), Date.now(), { err: e.message }]
        )
      await sleep(150)
      const tag = `D${++n}Z`,
        seen = s.until(tag)
      s.type(`clear; sh ${join(W, 'dialog.sh')} ${i} ${stamp} ${tag.slice(0, 2)} ${tag.slice(2)}\r`)
      await seen
      const t = performance.now(),
        [at, clock, r] = await w
      a.push(+(at - t).toFixed(1))
      why.push(r.err ?? r.blockedReason ?? `none:${r.satisfied}`)
      early.push(clock < +readFileSync(stamp, 'utf8'))
      s.type('\r')
      await sleep(100)
      await x.rpc('terminal.close', { terminal: s.handle }).catch(() => {})
    }
    return { a, why, early }
  },
  // Last, because reading the counters slows the server.
  peak: async (x) => {
    const top = { priv: 0, rss: 0, sum: 0, anon: 0 }
    let on = true
    const look = () => {
      const m = x.mem()
      for (const k of Object.keys(top)) {
        top[k] = Math.max(top[k], m[k])
      }
    }
    const watch = (async () => {
      while (on) {
        look()
        await sleep(100)
      }
    })()
    await run(x.t1, 'seq 1 3000000')
    on = false
    await watch
    return { a: [top.priv], ...top, tree: top.anon + x.files() }
  }
}
const put = (o) =>
  appendFileSync(OUT, `${JSON.stringify({ job: process.env.JOB_N ?? '0', ...o })}\n`)
const shuffle = (list) =>
  list
    .map((q) => [Math.random(), q])
    .sort((p, q) => p[0] - q[0])
    .map((q) => q[1])
// Over 4 rounds each server takes each place once and follows each other server once.
const SQUARE = [
  [0, 1, 3, 2],
  [1, 2, 0, 3],
  [2, 3, 1, 0],
  [3, 0, 2, 1]
]
const block = {}
const order = (step) => {
  if (r % 4 === 0) {
    block[step] = { rows: shuffle(SQUARE), names: shuffle(V) }
  }
  return block[step].rows[r % 4].map((k) => block[step].names[k])
}
const reap = async () => {
  for (const s of Object.values(S)) {
    try {
      s.mux?.close?.()
      process.kill(s.c.pid, 'SIGTERM')
    } catch {}
  }
  await sleep(1500)
  for (const p of readdirSync('/proc')) {
    if (/^\d+$/.test(p) && +p !== process.pid) {
      try {
        if (readFileSync(`/proc/${p}/environ`, 'utf8').includes(`${root}/`)) {
          process.kill(+p, 'SIGKILL')
        }
      } catch {}
    }
  }
  await sleep(500)
  for (const k of Object.keys(S)) {
    delete S[k]
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
let r = 0,
  code = 0
put({
  op: 'job',
  cpu: cpus()[0].model,
  cores: cpus().length,
  node: process.version,
  at: Date.now()
})
for (; r < ROUNDS && !code; r++) {
  const from = Date.now()
  try {
    const folders = shuffle(['s1', 's2', 's3', 's4'])
    FOLDER = Object.fromEntries(V.map((v, i) => [v, folders[i]]))
    for (const [pos, v] of order('start').entries()) {
      const first = await boot(v, true)
      await sleep(300)
      const x = await boot(v)
      put({ r, op: 'startFirst', v, pos, a: [first] })
      put({ r, op: 'startAgain', v, pos, a: [x.start], ...x.note })
    }
    await sleep(25000)
    for (const v of shuffle(V)) {
      put({ r, op: 'idle', v, ...memoryRow(S[v]) })
    }
    for (const [op, f] of Object.entries(OPS)) {
      for (const [pos, v] of order(op).entries()) {
        const x = S[v],
          core = [x.core()],
          at = Date.now(),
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
        const c1 = x.cpu(),
          ms = Math.round(performance.now() - t0)
        core.push(x.core())
        put({ r, op, v, pos, at, core, ...res, cpu: c1[0] - c0[0], dcpu: c1[1] - c0[1], ms })
      }
    }
    for (const v of shuffle(V)) {
      put({ r, op: 'after', v, ...memoryRow(S[v]) })
    }
    put({ r, op: 'roundDone', v: 'all', ms: Date.now() - from })
  } catch (e) {
    // One failed round voids the study, so there is no point in going on.
    console.log('ROUND FAILED', r, e.message.slice(0, 300))
    put({ r, op: 'round', v: 'all', err: e.message.slice(0, 300) })
    code = 1
  }
  await reap()
}
console.log('rounds', r)
process.exit(code)

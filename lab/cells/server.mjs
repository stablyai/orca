// LAB ONLY. ARMS=.. ROWS=output50,styled,typingFlood node server.mjs <rounds> <out.jsonl>   speed, then memory of the packed servers side by side; see RULE.md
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
import { createHash } from 'node:crypto'
const W = import.meta.dirname,
  C = createRequire(import.meta.url)('./client.cjs')
const ROUNDS = +process.argv[2],
  OUT = process.argv[3],
  V = process.env.ARMS.split(','),
  ROWS = process.env.ROWS.split(','),
  MAC = process.platform === 'darwin',
  CORES = process.env.SERVER_CORES ?? '0-2'
// Every build runs from its own copy of the files, or Linux splits their memory between the builds that share them.
const ARMS = Object.fromEntries(
  ['base', 'same', 'third', 'fix'].flatMap((slot) => [
    [`n-${slot}`, { slot, node: true }],
    [`b-${slot}`, { slot }]
  ])
)
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')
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
const processes = () =>
  MAC
    ? execFileSync('/bin/ps', ['-axww', '-o', 'pid=,command='], { maxBuffer: 1 << 26 })
        .toString()
        .split('\n')
        .map((l) => l.trim().match(/^(\d+) (.*)$/))
        .filter(Boolean)
        .map((m) => [+m[1], m[2]])
    : readdirSync('/proc')
        .filter((p) => /^\d+$/.test(p))
        .map((p) => [+p, read(`/proc/${p}/cmdline`).replaceAll('\0', ' ')])
const program = (p) =>
  MAC ? execFileSync('/bin/ps', ['-o', 'comm=', '-p', p]).toString().trim() : `/proc/${p}/exe`
const hostPid = (folder) => {
  const found = processes().filter(
    ([, c]) =>
      /^\S*orca-terminal-host /.test(c) && c.includes('--listen') && c.includes(`${folder}/`)
  )
  if (found.length !== 1) {
    throw new Error(`${found.length} terminal hosts under ${folder}`)
  }
  return found[0][0]
}
async function boot(v) {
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
  const cache = join(L, `orcad-${A.node ? P.node : P.bun}`, '.orcad-compile-cache')
  const cached = existsSync(cache)
    ? +execFileSync('du', ['-sk', cache]).toString().split('\t')[0]
    : 0
  if (A.node && r >= 0 && cached < 1000) {
    throw new Error(`${v} has no saved compile cache`)
  }
  const env = {
    HOME: h,
    USER: 'bench',
    SHELL: '/bin/bash',
    PATH: '/usr/bin:/bin',
    LANG: 'C.UTF-8',
    TERM: 'xterm-256color',
    BASH_SILENCE_DEPRECATION_WARNING: '1',
    ORCA_USER_DATA: u,
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1',
    ORCA_ORCAD_MANAGED_ACTIVATION_ROOT: join(base, 'act')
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
  const c = spawn(
    MAC ? cmd[0] : 'taskset',
    [...(MAC ? cmd.slice(1) : ['-c', CORES, ...cmd]), '--json', '--port', '0'],
    {
      env,
      cwd: h,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true
    }
  )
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
  const exe =
    processes()
      .find(([p]) => p === daemon)?.[1]
      .split(' ')[0] ?? ''
  // On macOS the Bun server runs its terminal daemon on Bun too.
  if (!exe.endsWith('/bin/node') && !(MAC && !A.node && exe.endsWith('/orcad'))) {
    throw new Error(`${v} daemon is on another runtime: ${exe}`)
  }
  const stat = (p) => {
    if (MAC) {
      const t = execFileSync('/bin/ps', ['-o', 'time=', '-p', p]).toString().trim().split(':')
      return Math.round(1000 * t.reduce((sum, part) => 60 * sum + +part, 0))
    }
    const f = readFileSync(`/proc/${p}/stat`, 'utf8').split(') ')[1].split(' ')
    return (+f[11] + +f[12]) * 10
  }
  const x = (S[v] = {
    v,
    start,
    fr: {},
    daemon,
    c,
    rpc,
    pair,
    cpu: () => [stat(c.pid), stat(daemon), stat(x.host)],
    note: { port: +new URL(pair.endpoint).port, folder: FOLDER[v], at, cached }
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
  x.host = hostPid(base)
  x.hostSha = sha(program(x.host))
  const home = join(L, `orcad-${A.node ? P.node : P.bun}`)
  x.code = sha(join(home, 'daemon-entry.js'))
  if (!processes().some(([p, c]) => p === x.daemon && c.includes(`${L}/`))) {
    throw new Error(`${v} runs a daemon from elsewhere`)
  }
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
  // Coloured text and an agent's screens.
  styled: async (x) => {
    let ms = 0
    for (let i = 0; i < 6; i++) {
      ms += await run(x.t1, `cat ${AGENT}`)
    }
    return { a: [ms] }
  },
  typingQuiet: async (x) => ({ a: await typing(x.t2, 20) }),
  typingFlood: async (x) => {
    await flood(x)
    const a = await typing(x.t2, 80)
    await stopFlood(x)
    return { a }
  },
  ctrlC: async (x) => {
    const a = []
    for (let i = 0; i < 10; i++) {
      await flood(x)
      a.push(+(await stopFlood(x)).toFixed(2))
      await sleep(100)
    }
    return { a }
  }
}
const put = (o) =>
  appendFileSync(OUT, `${JSON.stringify({ job: process.env.JOB_N ?? '0', ...o })}\n`)
const shuffle = (list) =>
  list
    .map((q) => [Math.random(), q])
    .sort((p, q) => p[0] - q[0])
    .map((q) => q[1])
// Memory of the server and its daemon with 30 more terminals, each with a full scrollback of plain text, in MB.
const FIELDS = ['Pss', 'Pss_Anon', 'Private_Dirty', 'Private_Clean', 'Shared_Clean', 'Shared_Dirty']
const usage = (p) => {
  const f = read(`/proc/${p}/smaps_rollup`)
  return Object.fromEntries(
    FIELDS.map((k) => [k, +(+f.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm'))[1] / 1024).toFixed(1)])
  )
}
const open = async (x) => {
  x.more = []
  while (x.more.length < 30) {
    x.more.push(...(await Promise.all(Array.from({ length: 6 }, () => x.term()))))
  }
}
const fill = async (x) => {
  for (const t of x.more) {
    await run(t, 'seq 1000001 1006000')
  }
}
const alive = (p) => {
  try {
    process.kill(p, 0)
    return true
  } catch {
    return false
  }
}
const reap = async () => {
  for (const s of Object.values(S)) {
    try {
      s.mux?.close?.()
      process.kill(s.c.pid, 'SIGTERM')
    } catch {}
  }
  // Node saves its compile cache on the way out. A server killed before that starts without it next time and holds 120 MB more.
  const gone = Object.values(S).map((s) => s.c.pid)
  for (let i = 0; i < 600 && gone.some((p) => alive(p)); i++) {
    await sleep(100)
  }
  const late = gone.filter((p) => alive(p)).length
  if (late) {
    console.log('servers killed before they ended', late)
  }
  await sleep(1500)
  // On macOS other programs' environments are hidden, but shells end with their terminal host.
  const ours = MAC
    ? processes()
        .filter(([, c]) => c.includes(`${root}/`))
        .map(([p]) => p)
        .concat(Object.values(S).flatMap((q) => [q.c.pid, q.daemon, q.host ?? q.c.pid]))
    : processes()
        .map(([p]) => p)
        .filter((p) => read(`/proc/${p}/environ`).includes(`${root}/`))
  for (const p of new Set(ours)) {
    if (p !== process.pid) {
      try {
        process.kill(p, 'SIGKILL')
      } catch {}
    }
  }
  await sleep(500)
  for (const k of Object.keys(S)) {
    delete S[k]
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
// Round -1 is not counted: it only fills the compile caches.
let r = -1,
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
    const folders = shuffle(V.map((_, i) => `s${i + 1}`))
    FOLDER = Object.fromEntries(V.map((v, i) => [v, folders[i]]))
    for (const v of shuffle(V)) {
      const x = await boot(v)
      put({ r, op: 'up', v, ...x.note, host: x.hostSha, code: x.code })
    }
    await sleep(8000)
    for (const [op, f] of Object.entries(OPS).filter(
      ([op]) => op === 'warm' || ROWS.includes(op)
    )) {
      for (const [pos, v] of shuffle(V).entries()) {
        const x = S[v],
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
        put({
          r,
          op,
          v,
          pos,
          at,
          ...res,
          cpu: c1[0] - c0[0],
          dcpu: c1[1] - c0[1],
          hcpu: c1[2] - c0[2],
          ms
        })
      }
    }
    const weigh = async (op) => {
      await sleep(12000)
      for (const v of shuffle(V)) {
        put({ r, op, v, daemon: usage(S[v].daemon), server: usage(S[v].c.pid) })
      }
    }
    // 30 more terminals, first empty, then each with a full scrollback.
    for (const v of shuffle(V)) {
      await open(S[v])
    }
    await weigh('idleMemory')
    for (const v of shuffle(V)) {
      await fill(S[v])
    }
    await weigh('fullMemory')
    await reap()
    put({ r, op: 'roundDone', v: 'all', ms: Date.now() - from })
  } catch (e) {
    // One failed round voids this processor's answer, so there is no point in going on.
    console.log('ROUND FAILED', r, e.message.slice(0, 300))
    put({ r, op: 'round', v: 'all', err: e.message.slice(0, 300) })
    code = 1
  }
  await reap()
}
console.log('rounds', r)
process.exit(code)

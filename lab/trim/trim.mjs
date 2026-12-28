// LAB ONLY. FAMILY=ssh-node|serve-node|ssh-bun node trim.mjs <speed rounds> <rest rounds> <busy minutes> <out.jsonl>   see RULE.md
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
const [SPEED, REST, BUSY] = process.argv.slice(2, 5).map(Number),
  ROUNDS = SPEED + REST + (BUSY ? 1 : 0),
  OUT = process.argv[5],
  V = (process.env.ARMS ?? 'rel,same,main,fix').split(','),
  FAMILY = process.env.FAMILY,
  NODE = FAMILY !== 'ssh-bun',
  ROWS = ['output50', 'typingFlood'],
  CORES = process.env.SERVER_CORES ?? '0-2'
// Each server has its own copy of the files and is started by the launch code of its own version.
const LAUNCH = Object.fromEntries(
  V.map((v) => [v, createRequire(import.meta.url)(`./launch-${v === 'same' ? 'rel' : v}.cjs`)])
)
const sha = (f) => createHash('sha256').update(readFileSync(f)).digest('hex')
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  root = join(W, 'runs/perf'),
  S = {}
rmSync(root, { recursive: true, force: true })
const HOST = {
  relayPlatform: `linux-${process.arch}`,
  os: 'linux',
  arch: process.arch,
  pathFlavor: 'posix',
  commandDialect: 'posix',
  pathSeparator: '/',
  pathDelimiter: ':'
}
let FOLDER = {},
  COLD = false
const read = (f) => {
  try {
    return readFileSync(f, 'utf8')
  } catch {
    return ''
  }
}
const processes = () =>
  readdirSync('/proc')
    .filter((p) => /^\d+$/.test(p))
    .map((p) => [+p, read(`/proc/${p}/cmdline`).replaceAll('\0', ' ')])
const program = (p) => `/proc/${p}/exe`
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
  const L = join(W, 'slots', v),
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
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1',
    ...(process.env.EXTRA_ENV ? JSON.parse(process.env.EXTRA_ENV) : {})
  }
  const version = NODE ? P.node : P.bun,
    slot = join(L, `orcad-${version}`),
    cache = join(slot, '.orcad-compile-cache')
  if (NODE && COLD) {
    rmSync(cache, { recursive: true, force: true })
  }
  const cached = existsSync(cache)
    ? +execFileSync('du', ['-sk', cache]).toString().split('\t')[0]
    : 0
  const line = (text) =>
    text.split('\n').find((x) => x.includes('orca_server_ready') && x.endsWith('}'))
  const act = join(base, 'act')
  let ready, pid
  const at = Date.now(),
    t0 = performance.now()
  if (FAMILY.startsWith('ssh')) {
    const script = LAUNCH[v].orcadLaunchCommand(
      HOST,
      {
        remoteInstallDir: slot,
        nodePath: node,
        fullVersion: version,
        userDataDir: u,
        bindHost: '127.0.0.1',
        port: 0,
        activationRoot: act
      },
      'nohup'
    )
    const c = spawn('taskset', ['-c', CORES, '/bin/sh', '-c', script], {
      env,
      cwd: h,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true
    })
    let said = ''
    c.stdout.on('data', (d) => (said += d))
    c.stderr.on('data', (d) => (said += d))
    const readiness = join(slot, '.orcad-readiness')
    rmSync(readiness, { force: true })
    while (!ready) {
      await sleep(2)
      const l = line(read(readiness))
      ready = l && JSON.parse(l)
      if (performance.now() - t0 > 90000) {
        throw new Error(
          `${v} boot timeout ${said.slice(-600)} ${read(join(slot, 'orcad.log')).slice(-900)}`
        )
      }
    }
  } else {
    const spec = LAUNCH[v].orcadServeProcessSpec(
      { kind: 'orcad', runtime: node, entry: join(slot, 'orcad.js'), version },
      { json: true, port: '0' },
      u,
      env
    )
    const c = spawn('taskset', ['-c', CORES, spec.program, ...spec.args], {
      env: spec.env,
      cwd: spec.cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: true
    })
    let o = '',
      err = ''
    c.stderr.on('data', (d) => (err = (err + d).slice(-3000)))
    ready = await new Promise((ok, no) => {
      c.stdout.on('data', (d) => {
        o += d
        const l = line(o)
        if (l) {
          ok(JSON.parse(l))
        }
      })
      c.on('exit', (k) => no(new Error(`${v} exit ${k} ${err}`)))
      setTimeout(() => no(new Error(`${v} boot timeout ${err}`)), 90000).unref()
    })
  }
  const start = performance.now() - t0
  pid = JSON.parse(readFileSync(join(u, 'orca-runtime.json'))).pid
  const c = { pid }
  const startCpu = +readFileSync(`/proc/${c.pid}/stat`, 'utf8').split(') ')[1].split(' ')[11] * 10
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
  if (!exe.endsWith('/bin/node')) {
    throw new Error(`${v} daemon is on another runtime: ${exe}`)
  }
  const stat = (p) => {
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
    note: {
      port: +new URL(pair.endpoint).port,
      folder: FOLDER[v],
      at,
      start: Math.round(start),
      startCpu,
      cached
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
  x.host = hostPid(base)
  x.hostSha = sha(program(x.host))
  x.code = sha(join(slot, 'daemon-entry.js'))
  x.tuned = [c.pid, daemon].map((p) => +read(`/proc/${p}/environ`).includes('mmap_threshold'))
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
  typingFlood: async (x) => {
    await flood(x)
    const a = await typing(x.t2, 80)
    await stopFlood(x)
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
const fill = async (x) => {
  const more = []
  while (more.length < 30) {
    more.push(...(await Promise.all(Array.from({ length: 6 }, () => x.term()))))
  }
  for (const t of more) {
    await run(t, 'seq 1000001 1006000')
  }
}
// Steady work that never leaves two quiet minutes: output, RPCs, and terminals that come and go.
const busy = async (x, on) => {
  try {
    x.t1.type('while :; do seq 1 6000; sleep 0.05; done\r')
    while (on()) {
      const t = await x.term()
      await run(t, 'seq 1000001 1006000')
      await x.rpc('terminal.close', { terminal: t.handle })
      for (let i = 0; i < 5; i++) {
        await x.rpc('worktree.list', {})
        await sleep(300)
      }
    }
    x.t1.type('\x03')
  } catch (e) {
    return e.message.slice(0, 300)
  }
}
const reap = async () => {
  for (const s of Object.values(S)) {
    try {
      s.mux?.close?.()
      process.kill(s.c.pid, 'SIGTERM')
    } catch {}
  }
  // Long enough for Node to save its compile cache.
  await sleep(5000)
  const ours = processes()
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
    const folders = shuffle(V.map((_, i) => `s${i + 1}`))
    FOLDER = Object.fromEntries(V.map((v, i) => [v, folders[i]]))
    COLD = r % 2 === 0
    for (const v of shuffle(V)) {
      const x = await boot(v)
      put({ r, op: 'up', v, ...x.note, host: x.hostSha, code: x.code, tuned: x.tuned })
    }
    await sleep(8000)
    for (const v of shuffle(V)) {
      put({ r, op: 'idle', v, daemon: usage(S[v].daemon), server: usage(S[v].c.pid) })
    }
    const kind = r < SPEED ? 'speed' : r < SPEED + REST ? 'rest' : 'busy'
    const note = (op) => {
      for (const v of shuffle(V)) {
        put({ r, op, v, daemon: usage(S[v].daemon), server: usage(S[v].c.pid), cpuAll: S[v].cpu() })
      }
    }
    if (kind === 'busy') {
      let on = true
      const loops = V.map((v) => busy(S[v], () => on))
      for (let m = 1; m <= BUSY; m++) {
        await sleep(60_000)
        note(`busy${m}`)
      }
      on = false
      const failed = (await Promise.all(loops)).filter(Boolean)
      if (failed.length) {
        throw new Error(failed[0])
      }
      await reap()
      put({ r, op: 'roundDone', v: 'all', ms: Date.now() - from })
      continue
    }
    if (kind === 'rest') {
      await sleep(300_000)
      note('rested')
    }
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
    for (const v of shuffle(V)) {
      await fill(S[v])
    }
    for (const after of kind === 'rest' ? [12, 300] : [12]) {
      await sleep(after * 1000)
      for (const v of shuffle(V)) {
        put({ r, op: 'memory', v, after, daemon: usage(S[v].daemon), server: usage(S[v].c.pid) })
      }
    }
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

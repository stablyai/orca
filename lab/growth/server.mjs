// LAB ONLY. FAMILY=ssh-node|serve-node ARMS=a,b started by session.mjs
import { spawn, execFileSync } from 'node:child_process'
import * as fs from 'node:fs'
import { join } from 'node:path'
import { createConnection } from 'node:net'
import { createRequire } from 'node:module'
import { createHash } from 'node:crypto'
import { randomUUID } from 'node:crypto'
const { mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } = fs
const W = import.meta.dirname,
  C = createRequire(import.meta.url)('./client.cjs')
const [KIND, SHAPE] = process.argv.slice(2, 4),
  MIN = +(process.env.MINUTE ?? 60000),
  OUT = process.argv[4],
  V = process.env.ARMS.split(','),
  FAMILY = process.env.FAMILY,
  NODE = FAMILY !== 'ssh-bun',
  CORES = process.env.SERVER_CORES ?? '0-2'
// Each server has its own copy of the files; all are started by the same launch code.
const LAUNCH = createRequire(import.meta.url)('./launch.cjs')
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
// `orca serve` keeps its compile cache in the profile, which every round starts anew.
const profileCache = (v) => join(root, FOLDER[v], 'u', 'orcad-compile-cache')
const savedCache = (v) => join(W, 'saved-cache', v)
async function boot(v) {
  const base = join(root, FOLDER[v]),
    h = join(base, 'h'),
    u = join(base, 'u'),
    repo = join(base, 'repo')
  const first = !existsSync(repo)
  mkdirSync(join(base, 'bin'), { recursive: true })
  for (const d of [h, u, repo]) {
    mkdirSync(d, { recursive: true })
  }
  writeFileSync(join(h, '.bashrc'), `export PATH='${base}/bin:/usr/bin:/bin'\nPS1='@@P> '\n`)
  writeFileSync(join(h, '.bash_profile'), '. ~/.bashrc\n')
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
  writeFileSync(
    join(base, 'bin/kiro-cli'),
    readFileSync(join(W, 'kiro-cli'), 'utf8').replace(/^#!.*/, `#!${node}`),
    { mode: 0o755 }
  )
  const env = {
    HOME: h,
    USER: 'bench',
    SHELL: '/bin/bash',
    PATH: `${base}/bin:/usr/bin:/bin`,
    LANG: 'C.UTF-8',
    TERM: 'xterm-256color',
    ORCA_BACKGROUND_LAUNCH: '1',
    ORCA_TELEMETRY_DISABLED: '1',
    DO_NOT_TRACK: '1',
    ...(process.env.EXTRA_ENV ? JSON.parse(process.env.EXTRA_ENV) : {}),
    LD_PRELOAD: join(W, 'trimlog.so'),
    TRIM_LOG: join(base, 'trim.log'),
    ...(KIND === 'overlap' ? { TRIM_FIFO: join(base, 'fifo') } : {})
  }
  if (KIND === 'overlap') {
    execFileSync('mkfifo', [join(base, 'fifo')])
  }
  const version = NODE ? P.node : P.bun,
    slot = join(L, `orcad-${version}`),
    cache = FAMILY.startsWith('ssh') ? join(slot, '.orcad-compile-cache') : profileCache(v)
  if (NODE && COLD) {
    rmSync(cache, { recursive: true, force: true })
  }
  if (!FAMILY.startsWith('ssh') && existsSync(savedCache(v)) && !COLD) {
    fs.cpSync(savedCache(v), cache, { recursive: true })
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
    const script = LAUNCH.orcadLaunchCommand(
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
    const spec = LAUNCH.orcadServeProcessSpec(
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
  // Every message with its time: [sent, kind, ms until the answer, name].
  const sent = [],
    noted = (kind, name, began) =>
      sent.push([
        began,
        kind,
        +(performance.timeOrigin + performance.now() - began).toFixed(2),
        name
      ]),
    clock = () => +(performance.timeOrigin + performance.now()).toFixed(2)
  const rpc = async (method, params = null, poll = false) => {
    const began = clock()
    try {
      return await ask(method, params, poll ? { idlePassive: true } : {})
    } finally {
      noted(poll ? 'poll' : 'use', method, began)
    }
  }
  const ask = (method, params, tags) =>
    new Promise((ok, no) => {
      const s = createConnection(ep)
      let b = ''
      s.on('error', no)
      s.on('connect', () =>
        s.write(`${JSON.stringify({ id: '1', authToken: m.authToken, method, params, ...tags })}\n`)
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
    sent,
    noted,
    clock,
    t0: Date.now(),
    pair,
    cpu: () => [stat(c.pid), stat(daemon)],
    note: {
      port: +new URL(pair.endpoint).port,
      folder: FOLDER[v],
      at,
      start: Math.round(start),
      startCpu,
      cached
    }
  })
  x.repo = repo
  x.pair = pair
  x.base = base
  x.h = h
  x.code = sha(join(slot, 'daemon-entry.js'))
  if (!processes().some(([p, c]) => p === x.daemon && c.includes(`${L}/`))) {
    throw new Error(`${v} runs a daemon from elsewhere`)
  }
  return x
}
// What a desktop does after connecting: a project, four terminals and one chat.
async function attach(x) {
  const { v, rpc, pair, repo } = x
  const step = async (what, run) => {
    const t = performance.now(),
      value = await run()
    put({ op: 'step', v, what, ms: +(performance.now() - t).toFixed(1) })
    return value
  }
  await step('add a project', () => rpc('repo.add', { path: repo }))
  x.mark = 0
  x.repoId = (await rpc('repo.list', {})).repos[0].id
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
  x.term = async (sel = x.sel) => {
    const terminal = (await rpc('terminal.create', { worktree: sel })).terminal.handle,
      id = next++,
      s = { un: 0, t: null },
      snapped = new Promise((r) => (s.snap = r))
    streams.set(id, s)
    x.noted('use', 'subscribe', x.clock())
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
    s.type = (t) => {
      x.noted('key', 'input', x.clock())
      x.mux.sendBinary(
        C.encodeTerminalStreamFrame({
          opcode: 7,
          streamId: id,
          seq: 0,
          payload: C.encodeTerminalStreamText(t)
        })
      )
    }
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
  x.t1 = await step('first terminal', () => x.term())
  x.t2 = await step('second terminal', () => x.term())
  x.t3 = await x.term()
  x.t4 = await x.term()
  await sleep(1500)
  for (const t of [x.t1, x.t2, x.t3, x.t4]) {
    const w = t.until(PROMPT)
    t.type(`PS1='@@''P> '\r`)
    await w
  }
  await openChat(x)
}
const openChat = async (x) => {
  const id = randomUUID(),
    made = await x.rpc(
      'agentSession.create',
      C.structuredAgentSessionCreateParams({
        sessionId: id,
        worktree: x.sel,
        agent: 'kiro',
        randomUuid: randomUUID,
        firstMessage: { clientMessageId: randomUUID(), body: words('count please') }
      })
    )
  if (!made.ok) {
    throw new Error(JSON.stringify(made).slice(0, 600))
  }
  x.chats = [...(x.chats ?? []), id]
  await turns(x, (x.turns = (x.turns ?? 0) + 1))
}
const words = (text) => ({ kind: 'message', role: 'user', blocks: [{ type: 'text', text }] })
const turns = async (x, n) => {
  for (let i = 0; i < 240; i++) {
    if (read(join(x.h, 'kiro.log')).split('TURN complete 2000').length > n) {
      return
    }
    await sleep(250)
  }
  throw new Error(`${x.v}: no chat turn ${n}`)
}
const say = async (x, id = x.chats[0]) => {
  let sent
  for (let k = 0; k < 5 && !sent?.ok; k++) {
    const h = await x.rpc('agentSession.history', { sessionId: id, direction: 'tail' })
    sent = await x.rpc(
      'agentSession.send',
      C.structuredAgentSessionMessageSendMutation({
        sessionId: id,
        clientOperationId: C.createStructuredAgentSessionOperationId(randomUUID),
        expectedRuntimeFence: (h.page ?? h).fence ?? h.fence ?? 1,
        body: words('and again')
      })
    )
    if (!sent.ok) {
      await sleep(1000)
    }
  }
  await turns(x, (x.turns += 1))
}
const PROMPT = '@@P> '
const put = (o) =>
  fs.appendFileSync(OUT, `${JSON.stringify({ job: process.env.JOB_N ?? '0', ...o })}\n`)
const done = (from) => put({ op: 'roundDone', v: 'all', ms: Date.now() - from })
const shuffle = (list) =>
  list
    .map((q) => [Math.random(), q])
    .sort((p, q) => p[0] - q[0])
    .map((q) => q[1])
const reap = async () => {
  for (const s of Object.values(S)) {
    try {
      s.mux?.close?.()
      process.kill(s.c.pid, 'SIGTERM')
    } catch {}
  }
  // Long enough for Node to save its compile cache.
  for (let i = 0; i < 120 && Object.values(S).some((s) => existsSync(`/proc/${s.c.pid}`)); i++) {
    await sleep(500)
  }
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
  for (const v of V.filter((q) => FOLDER[q] && existsSync(profileCache(q)))) {
    rmSync(savedCache(v), { recursive: true, force: true })
    fs.cpSync(profileCache(v), savedCache(v), { recursive: true })
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 5 })
}
const place = () => {
  const folders = shuffle(V.map((_, i) => `s${i + 1}`))
  FOLDER = Object.fromEntries(V.map((v, i) => [v, folders[i]]))
}
export {
  KIND,
  SHAPE,
  MIN,
  V,
  S,
  sleep,
  read,
  put,
  done,
  shuffle,
  reap,
  place,
  boot,
  attach,
  openChat,
  say
}

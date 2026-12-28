// LAB ONLY. node perf.mjs <kind:rounds,...> <out.jsonl> <arm,arm,...>   kinds: type, work, chat1, chat5; every round starts every server afresh
import { spawn, execFileSync } from 'node:child_process'
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  readdirSync,
  existsSync,
  rmSync,
  appendFileSync,
  chmodSync
} from 'node:fs'
import { join } from 'node:path'
import { availableParallelism } from 'node:os'
import { createConnection } from 'node:net'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
const W = import.meta.dirname,
  C = createRequire(import.meta.url)('./client.cjs'),
  Q = createRequire(import.meta.url)('./params.cjs'),
  INTEL = process.arch === 'x64'
const PLAN = process.argv[2].split(',').map((x) => [x.split(':')[0], Number(x.split(':')[1])]),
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
  old: { slot: 'old', node: true },
  mainA: { slot: 'bun', node: true },
  mainB: { slot: 'bun', node: true },
  bun: { slot: 'bun' },
  // The stuck-chat follow-up: two releases with log lines, each twice.
  a324: { slot: 'v324', node: true },
  b324: { slot: 'v324', node: true },
  a325: { slot: 'v325', node: true },
  b325: { slot: 'v325', node: true },
  // The before/after run of the fix (lab/stuck/FIX-RULE.md).
  beforeA: { slot: 'before', node: true },
  beforeB: { slot: 'before', node: true },
  afterA: { slot: 'after', node: true },
  afterB: { slot: 'after', node: true },
  // The final head (lab/signed/FINAL-RULE.md).
  finalA: { slot: 'final', node: true },
  oldexits: { slot: 'after', node: true, env: { ORCA_DARWIN_PROCESS_QUERY_BIN: join(W, 'broken/exits') } },
  'f-missing': { slot: 'f-missing', node: true },
  'f-noexec': { slot: 'f-noexec', node: true },
  'f-altered': { slot: 'f-altered', node: true },
  'f-garbage': { slot: 'final', node: true, env: { ORCA_DARWIN_PROCESS_QUERY_BIN: join(W, 'broken/garbage') } },
  'f-exits': { slot: 'final', node: true, env: { ORCA_DARWIN_PROCESS_QUERY_BIN: join(W, 'broken/exits') } },
  'f-killed': { slot: 'final', node: true, env: { ORCA_DARWIN_PROCESS_QUERY_BIN: join(W, 'broken/killed') } },
  'f-hangs': { slot: 'final', node: true, env: { ORCA_DARWIN_PROCESS_QUERY_BIN: join(W, 'broken/hangs') } },
  'f-arch': { slot: 'final', node: true, env: { ORCA_DARWIN_PROCESS_QUERY_BIN: join(W, 'broken/arch') } },
  // The fix with a broken helper (lab/signed/RULE.md, part B).
  'v-garbage': { slot: 'after', node: true, env: { ORCA_DARWIN_PROCESS_QUERY_BIN: join(W, 'broken/garbage') } },
  'v-exits': { slot: 'after', node: true, env: { ORCA_DARWIN_PROCESS_QUERY_BIN: join(W, 'broken/exits') } },
  'v-killed': { slot: 'after', node: true, env: { ORCA_DARWIN_PROCESS_QUERY_BIN: join(W, 'broken/killed') } },
  'v-hangs': { slot: 'after', node: true, env: { ORCA_DARWIN_PROCESS_QUERY_BIN: join(W, 'broken/hangs') } },
  'v-arch': { slot: 'after', node: true, env: { ORCA_DARWIN_PROCESS_QUERY_BIN: join(W, 'broken/arch') } },
  // The cause run (lab/stuck/RULE.md): one build of v1.4.325, one thing changed in each.
  plain: { slot: 'v325', node: true },
  helper: { slot: 'v325', node: true, env: { ORCA_DARWIN_PROCESS_QUERY_BIN: join(W, 'orca-process-query') } },
  threads: { slot: 'v325', node: true, env: { UV_THREADPOOL_SIZE: '16' } },
  noreuse: { slot: 'v325', node: true, env: { LAB_READY_REUSE_MS: '0' } }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  root = join(W, 'runs/perf'),
  S = {},
  VERSIONS = JSON.parse(readFileSync(join(W, 'slots/versions.json')))
rmSync(root, { recursive: true, force: true })
async function boot(v, only, chat) {
  const h = join(root, v, 'h'),
    u = join(root, v, 'u'),
    repo = join(root, v, 'repo')
  const first = !existsSync(repo)
  for (const d of [h, u, repo]) {
    mkdirSync(d, { recursive: true })
  }
  const PATH = chat ? `${join(root, v, 'bin')}:/usr/bin:/bin` : '/usr/bin:/bin'
  writeFileSync(join(h, '.bash_profile'), `export PATH='${PATH}'\nPS1='@@P> '\n`)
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
    P = VERSIONS[A.slot],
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
    PATH,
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
  const reader = []
  c.stderr.on('data', (d) => {
    err = (err + d).slice(-3000)
    reader.push(...String(d).split('\n').filter((l) => l.includes('[process-table]')))
  })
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
    home: h,
    data: u,
    stderr: () => err,
    reader: () => reader,
    helpers: () => execFileSync('/bin/ps', ['-axo', 'ppid=,args='], { encoding: 'utf8' }).split('\n').filter((l) => Number(l.trim().split(/\s+/)[0]) === c.pid && /process-query|broken\//.test(l)).length,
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
  if (chat) {
    x.repo = repo
    return x
  }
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
  typingQuiet: async (x) => ({ a: await typing(x.t2, 60) }),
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
    // Every order of many servers would not fit in memory.
    deck.push(...(V.length > 8 ? [shuffle([...V])] : shuffle(permutations(V))))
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
for (const slot of new Set(V.map((v) => ARMS[v].slot))) {
  const L = join(W, 'slots', slot),
    P = VERSIONS[slot],
    files = readdirSync(join(L, `orcad-${P.node}`, '.orcad-compile-cache'), { recursive: true })
  console.log(slot, 'compile cache files', files.length)
  if (files.length < 3) {
    throw new Error('the Node server has no compile cache')
  }
}
const TYPE_OPS = Object.fromEntries(['typingFlood', 'ctrlC'].map((k) => [k, OPS[k]])),
  WORK_OPS = Object.fromEntries(['output10', 'colour', 'agent'].map((k) => [k, OPS[k]]))
const chatText = (t) => ({ kind: 'message', role: 'user', blocks: [{ type: 'text', text: t }] })
const turns = (x) => {
  try {
    return readFileSync(join(x.home, 'kiro.log'), 'utf8').split('TURN complete 2000').length - 1
  } catch {
    return 0
  }
}
const waitTurns = async (x, want, seconds = 120) => {
  for (let i = 0; i < seconds * 2 && turns(x) < want; i++) {
    await sleep(500)
  }
  if (turns(x) < want) {
    console.log('STUCK', x.v, existsSync(join(x.home, 'kiro.log')) ? readFileSync(join(x.home, 'kiro.log'), 'utf8').slice(-3000) : 'no agent ever started')
    throw new Error(`${turns(x)} of ${want} chat turns in ${seconds} s`)
  }
}
const bootChat = async (v) => {
  const bin = join(root, v, 'bin'),
    L = [join(W, 'slots/bun/runtimes'), join(W, 'slots/v325/runtimes'), join(W, 'slots/before/runtimes')].find(existsSync)
  mkdirSync(bin, { recursive: true })
  // The same Node runs the stand-in agent beside every server.
  const node = join(L, readdirSync(L).find((d) => d.startsWith('node-')), 'bin/node')
  writeFileSync(join(bin, 'kiro-cli'), readFileSync(join(W, 'kiro-cli'), 'utf8').replace(/^#!.*/, `#!${node}`))
  chmodSync(join(bin, 'kiro-cli'), 0o755)
  return boot(v, false, true)
}
const openRepo = async (x) => {
  await x.rpc('settings.update', { nativeChatResumeWorkOnRestart: true })
  await x.rpc('repo.add', { path: x.repo })
  return (await x.rpc('worktree.list', {})).worktrees.find((q) => (q.path ?? '').includes(x.repo)).id
}
const makeChat = async (x, wt) => {
  const sessionId = randomUUID()
  const made = await x.rpc(
    'agentSession.create',
    Q.structuredAgentSessionCreateParams({
      sessionId,
      worktree: `id:${wt}`,
      agent: 'kiro',
      randomUuid: randomUUID,
      firstMessage: { clientMessageId: randomUUID(), body: chatText('count please') }
    })
  )
  if (!made.ok) {
    throw new Error(`chat not made ${JSON.stringify(made).slice(0, 200)}`)
  }
  return sessionId
}
const sendAgain = async (x, sessionId) => {
  let sent
  for (let k = 0; k < 5 && !sent?.ok; k++) {
    const h = await x.rpc('agentSession.history', { sessionId, direction: 'tail' })
    sent = await x.rpc(
      'agentSession.send',
      Q.structuredAgentSessionMessageSendMutation({
        sessionId,
        clientOperationId: Q.createStructuredAgentSessionOperationId(randomUUID),
        expectedRuntimeFence: (h.page ?? h).fence ?? h.fence ?? 1,
        body: chatText('and again')
      })
    )
    if (!sent.ok) {
      await sleep(2000)
    }
  }
  if (!sent.ok) {
    throw new Error(`message not taken ${JSON.stringify(sent).slice(0, 200)}`)
  }
}
// What a chat without an answer looks like, from the chat itself, the server and the process list.
const stuckFacts = async (x, ids, made) => {
  const tell = (what, t) => console.log(`FACT ${x.v} ${what} ${t}`)
  tell('made', JSON.stringify(made))
  for (const sessionId of ids) {
    const h = await x
      .rpc('agentSession.history', { sessionId, direction: 'tail' })
      .then(JSON.stringify, (e) => e.message)
    tell(`chat ${sessionId}`, h.length < 5000 ? h : `answered, ${h.length} characters`)
  }
  tell('server', x.stderr())
  tell(
    'processes',
    execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,lstart=,stat=,pcpu=,args='], { encoding: 'utf8' })
      .split('\n')
      .filter((l) => l.includes(`/${x.v}/`) || l.includes(` ${x.c.pid} `))
      .map((l) => l.slice(0, 260))
      .join('\n')
  )
  const log = (f) => (existsSync(join(x.home, f)) ? readFileSync(join(x.home, f), 'utf8') : 'none')
  tell('agent log', log('kiro.log').slice(-4000))
  tell('start log', log('orca-lab.log').slice(-20000))
}
// The start of a five-chat round alone, to catch a chat that never gets its answer.
// Busy cores and a steady stream of process reads, on this Mac or Linux machine only while chats are being made.
const load = () => {
  const run = (args) => spawn('/bin/sh', ['-c', args], { stdio: 'ignore' })
  const busy = [
    ...Array.from({ length: availableParallelism() * 2 }, () => run('exec yes >/dev/null')),
    run('while :; do /bin/ps -axo pid,ppid,pgid,lstart >/dev/null; done')
  ]
  return () => busy.forEach((c) => c.pid && c.kill('SIGKILL'))
}
const makeRound = async (r, count, loaded = false, sampled = false) => {
  const op = sampled ? 'makesample' : loaded ? 'makeload' : 'make'
  const order = orderFor(op)
  for (const v of order) {
    const x = await bootChat(v)
    const wt = await openRepo(x)
    const ids = [],
      made = [],
      unload = loaded ? load() : () => {},
      t0 = performance.now(),
      sampleFile = join(W, `sample-${r}-${v}.txt`)
    for (let i = 0; i < count; i++) {
      if (sampled && i === 1) {
        // What every thread of the server is doing while the ownership checks run.
        spawn('/usr/bin/sudo', ['-n', '/usr/bin/sample', String(x.c.pid), '3', '5', '-file', sampleFile], { stdio: 'ignore' })
      }
      ids.push(await makeChat(x, wt))
      made.push([Math.round(performance.now() - t0), new Date().toISOString().slice(11, 23), ids.at(-1)])
    }
    try {
      await waitTurns(x, count, loaded ? 120 : 60)
      unload()
      const log = join(x.home, 'orca-lab.log')
      const took = performance.now() - t0
      if (sampled) {
        await sleep(4000)
      }
      put({ r, op, v, order, a: [took], made, reader: x.reader(), helpers: x.helpers(), log: existsSync(log) ? readFileSync(log, 'utf8') : null })
    } catch (e) {
      unload()
      const failedLog = join(x.home, 'orca-lab.log')
      put({ r, op, v, order, err: e.message, made, reader: x.reader(), helpers: x.helpers(), log: existsSync(failedLog) ? readFileSync(failedLog, 'utf8') : null })
      await stuckFacts(x, ids, made)
      // Does it answer later by itself, and does a second message wake it?
      await sleep(180000)
      console.log(`FACT ${v} after three more minutes ${turns(x)} of ${count}`)
      put({ r, op: `${op}Later`, v, turns: turns(x), of: count })
      for (const id of ids) {
        const h = await x.rpc('agentSession.history', { sessionId: id, direction: 'tail' })
        if (JSON.stringify(h).length < 5000) {
          const sent = await sendAgain(x, id).then(() => 'taken', (error) => error.message)
          await sleep(20000)
          console.log(`FACT ${v} second message ${sent}, turns ${turns(x)}`)
        }
      }
      await stuckFacts(x, ids, made)
    }
  }
}
// Chats made before a restart, all used again after it, then left alone for five minutes.
const chatRound = async (r, count) => {
  const op = `chat${count}`,
    order = orderFor(op),
    fine = [],
    ids = {}
  const attempt = async (v, f) => {
    try {
      await f()
      return true
    } catch (e) {
      console.log('CHAT FAILED', r, op, v, e.message)
      put({ r, op, v, err: e.message.slice(0, 300) })
      return false
    }
  }
  for (const v of order) {
    const ok = await attempt(v, async () => {
      const x = await bootChat(v)
      const wt = await openRepo(x)
      ids[v] = []
      for (let i = 0; i < count; i++) {
        ids[v].push(await makeChat(x, wt))
      }
      await waitTurns(x, count)
      await sleep(3000)
      const gone = new Promise((done) => x.c.once('exit', () => done(true)))
      x.c.kill('SIGTERM')
      if (!(await Promise.race([gone, sleep(20000)]))) {
        throw new Error('server did not stop in 20 s')
      }
      await boot(v, false, true)
    })
    if (ok) {
      fine.push(v)
    }
  }
  await sleep(15000)
  const loaded = []
  for (const v of fine) {
    const x = S[v]
    const ok = await attempt(v, async () => {
      for (const sessionId of ids[v]) {
        await sendAgain(x, sessionId)
      }
      await waitTurns(x, count * 2)
    })
    if (ok) {
      loaded.push(v)
    }
  }
  const quietFrom = performance.now()
  await sleep(2000)
  for (const v of loaded) {
    put({ r, op: `${op}Loaded`, v, ...S[v].mem(), order })
  }
  await sleep(300000)
  const quiet = Math.round((performance.now() - quietFrom) / 1000)
  for (const v of loaded) {
    if (S[v].c.exitCode !== null || turns(S[v]) !== count * 2) {
      put({ r, op, v, err: `server ended or chats moved while quiet (${turns(S[v])} turns)` })
      continue
    }
    put({ r, op, v, ...S[v].mem(), quiet, order })
  }
  // Only to explain a difference: which part of the resident size macOS could drop.
  for (const v of loaded) {
    let detail
    try {
      detail = execFileSync('/usr/bin/footprint', [String(S[v].c.pid)], { encoding: 'utf8', timeout: 30000 }).slice(0, 6000)
    } catch (e) {
      detail = `none: ${e.message.slice(0, 200)}`
    }
    put({ r, op: `${op}Detail`, v, detail })
  }
}
const starts = async (r) => {
  const times = INTEL ? 1 : 3
  for (let i = 0; i < times; i++) {
    const order = orderFor('start')
    for (const v of order) {
      const first = await boot(v, true)
      await sleep(300)
      const last = i === times - 1,
        again = last ? (await boot(v)).start : await boot(v, true)
      put({ r, op: 'startFirst', v, a: [first], order })
      put({ r, op: 'startAgain', v, a: [again], order })
      if (!last) {
        try {
          execFileSync('/usr/bin/pkill', ['-9', '-f', `${join(root, v)}/`])
        } catch {}
        await sleep(300)
        rmSync(join(root, v), { recursive: true, force: true, maxRetries: 5 })
      }
    }
  }
}
// Kinds are spread evenly over the job, so a busy hour on the Mac cannot hit only one of them.
const total = PLAN.reduce((t, [, k]) => t + k, 0),
  kinds = PLAN.flatMap(([kind, k]) => Array.from({ length: k }, (_, i) => [(i + 0.5) / k, kind]))
    .toSorted((a, b) => a[0] - b[0])
    .map((x) => x[1])
if (process.env.TRIAL) {
  // One of each first, so a harness fault shows early.
  const lead = PLAN.map(([kind]) => kind)
  for (const kind of lead) {
    kinds.splice(kinds.indexOf(kind), 1)
  }
  kinds.unshift(...lead)
}
let code = 0,
  r = 0,
  bad = 0
const stopAt = Date.now() + Number(process.env.STOP_AFTER_MIN ?? 1e6) * 60000
for (; r < total && !code && Date.now() < stopAt; r++) {
  const began = Date.now(),
    kind = kinds[r]
  try {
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
        put({ r, kind, p, op, v, ...res, order, cpu: c1[0] - c0[0], dcpu: c1[1] - c0[1], ms: Math.round(performance.now() - t0) })
      }
    }
    if (kind === 'make' || kind === 'makeload' || kind === 'makesample') {
      await makeRound(r, 5, kind === 'makeload', kind === 'makesample')
    } else if (kind.startsWith('chat')) {
      await chatRound(r, Number(kind.slice(4)))
    } else if (kind === 'type') {
      await starts(r)
      await sleep(5000)
      await step('warm', ONCE.warm, 0)
      for (let p = 0; p < 6; p++) {
        for (const [op, f] of shuffle(Object.entries(TYPE_OPS))) {
          if (op !== 'ctrlC' || p < (INTEL ? 2 : 6)) {
            await step(op, f, p)
          }
        }
      }
      await step('typingQuiet', ONCE.typingQuiet, 0)
    } else if (kind === 'work') {
      for (const v of orderFor('boot')) {
        await boot(v)
      }
      await sleep(25000)
      const idleOrder = orderFor('idle')
      for (const v of idleOrder) {
        put({ r, op: 'idle', v, ...S[v].mem(), order: idleOrder })
      }
      await step('warm', ONCE.warm, 0)
      for (let p = 0; p < 6; p++) {
        for (const [op, f] of shuffle(Object.entries(WORK_OPS))) {
          await step(op, f, p)
        }
      }
      await step('detect', ONCE.detect, 0)
      const afterOrder = orderFor('after')
      for (const v of afterOrder) {
        put({ r, op: 'after', v, ...S[v].mem(), order: afterOrder })
      }
    } else {
      throw new Error(`no round of kind ${kind}`)
    }
  } catch (e) {
    console.log('ROUND FAILED', r, kind, e.stack)
    put({ r, op: 'round', v: 'all', err: e.message.slice(0, 300) })
    if (++bad > 3) {
      code = 1
    }
  }
  await reap()
  if (kind.startsWith('make')) {
    // The process reader must end with its server.
    const left = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,args='], { encoding: 'utf8' }).split('\n').filter((l) => l.includes('/bin/orca-process-query'))
    put({ r, op: 'leftover', v: 'all', left })
  }
  console.log('round', r, kind, 'took', Math.round((Date.now() - began) / 1000), 's')
  if (process.env.TRIAL && r < PLAN.length && readFileSync(OUT, 'utf8').includes('"err":')) {
    console.log('TRIAL STOPPED: an operation failed in the first rounds')
    code = 1
  }
}
console.log('rounds', r)
process.exit(code)

// LAB ONLY. node perf.mjs <minutes> <out.jsonl> <arm,arm,...>
import { spawn, execFileSync } from 'node:child_process'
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
  C = createRequire(import.meta.url)('./client.cjs')
const END = Date.now() + +process.argv[2] * 60_000,
  OUT = process.argv[3],
  V = process.argv[4].split(','),
  CORES = process.env.SERVER_CORES ?? '0-2'
const MEM = { BUN_OPTIONS: '--smol' }
const ARMS = {
  nodeA: { slot: 'aot', node: true },
  nodeB: { slot: 'aot', node: true },
  jit: { slot: 'jit' },
  aot: { slot: 'aot' },
  aotsmol: { slot: 'aot', env: MEM },
  order: { slot: 'order' },
  nodisk: { slot: 'nodisk' },
  nomin: { slot: 'nomin' },
  record: { slot: 'record', env: { BUN_AOT_ORDER_OUT: join(W, 'flood.order') } },
  profbun: {
    slot: 'nomin',
    env: { BUN_OPTIONS: `--cpu-prof --cpu-prof-md --cpu-prof-dir=${join(W, 'prof-bun')}` }
  },
  profnode: {
    slot: 'aot',
    node: true,
    env: { NODE_OPTIONS: `--cpu-prof --cpu-prof-dir=${join(W, 'prof-node')}` }
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  root = join(W, 'runs/perf'),
  S = {}
rmSync(root, { recursive: true, force: true })
async function boot(v) {
  const h = join(root, v, 'h'),
    u = join(root, v, 'u'),
    repo = join(root, v, 'repo')
  for (const d of [h, u, repo]) {
    mkdirSync(d, { recursive: true })
  }
  writeFileSync(join(h, '.bashrc'), "PS1='@@P> '\n")
  writeFileSync(join(repo, 'a.txt'), 'x\n')
  execFileSync(
    'sh',
    [
      '-c',
      'git init -qb main && git config user.email a@b && git config user.name x && git add -A && git commit -qm seed'
    ],
    { cwd: repo, env: { HOME: h, PATH: '/usr/bin:/bin' } }
  )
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
  const x = (S[v] = {
    v,
    fr: {},
    daemon,
    c,
    rpc,
    pair,
    cpu: () => [stat(c.pid), stat(daemon)],
    pd: () =>
      +/^Private_Dirty:\s+(\d+)/m.exec(readFileSync(`/proc/${c.pid}/smaps_rollup`, 'utf8'))[1]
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
  x.term = async () => {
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
const OPS = {
  bulk: async (x) => ({ a: [await run(x.t1, 'seq 1 1500000')] }),
  colour: async (x) => ({
    a: [
      await run(
        x.t1,
        `awk 'BEGIN{for(i=0;i<100000;i++)printf "\\033[3%dmline %d\\033[0m \\033[1mbold\\033[0m some text here\\n",i%8,i}'`
      )
    ]
  }),
  typingQuiet: async (x) => ({ a: await typing(x.t2, 30) }),
  typingFlood: async (x) => {
    await flood(x)
    const a = await typing(x.t2, 80)
    await stopFlood(x)
    return { a }
  },
  ctrlC: async (x) => {
    const a = []
    for (let i = 0; i < 6; i++) {
      await flood(x)
      a.push(+(await stopFlood(x)).toFixed(2))
      await sleep(100)
    }
    return { a }
  }
}
const c_ = (pid, v) =>
  spawn(
    'sudo',
    [
      'perf',
      'record',
      '-F',
      '1999',
      '-g',
      '-p',
      String(pid),
      '-o',
      `perf-${v}.data`,
      '--',
      'sleep',
      '3'
    ],
    { stdio: 'inherit' }
  )
if (process.env.ONLY) {
  for (const k of Object.keys(OPS)) {
    if (!process.env.ONLY.split(',').includes(k)) {
      delete OPS[k]
    }
  }
}
let code = 0
try {
  for (const v of V) {
    await boot(v)
  }
  await sleep(+(process.env.SETTLE_MS ?? 45000))
  let r = 0
  for (; Date.now() < END; r++) {
    for (const [op, f] of Object.entries(OPS)) {
      for (const v of V.map((q) => [Math.random(), q])
        .sort((p, q) => p[0] - q[0])
        .map((q) => q[1])) {
        const x = S[v],
          c0 = x.cpu(),
          t0 = performance.now()
        x.fr = {}
        let res
        const pf = process.env.DIAG && r === 1 && op === 'typingFlood'
        const rec = pf
          ? [c_(x.c.pid, v)]
          : process.env.DIAG && r === 2 && op === 'typingFlood'
            ? [
                spawn(
                  'sudo',
                  [
                    'timeout',
                    '-s',
                    'INT',
                    '3',
                    'strace',
                    '-f',
                    '-c',
                    '-o',
                    `st-${v}.txt`,
                    '-p',
                    String(x.c.pid)
                  ],
                  { stdio: 'ignore' }
                )
              ]
            : []
        try {
          res = await f(x)
        } catch (e) {
          res = { err: e.message.slice(0, 300) }
          await recover(x)
        }
        void rec
        await sleep(rec.length ? 5000 : 150)
        const c1 = x.cpu()
        appendFileSync(
          OUT,
          `${JSON.stringify({ job: process.env.JOB_N ?? '0', r, op, v, ...res, cpu: c1[0] - c0[0], dcpu: c1[1] - c0[1], ms: Math.round(performance.now() - t0), fr: x.fr, ...(op === 'ctrlC' ? { pd: x.pd() } : {}) })}\n`
        )
      }
    }
  }
  console.log('rounds', r)
} catch (e) {
  console.log('FATAL', e.stack)
  code = 1
} finally {
  for (const s of Object.values(S)) {
    try {
      process.kill(s.c.pid, 'SIGTERM')
    } catch {}
  }
  await sleep(+(process.env.EXIT_MS ?? 2000))
  for (const p of readdirSync('/proc')) {
    if (/^\d+$/.test(p) && +p !== process.pid) {
      try {
        if (readFileSync(`/proc/${p}/environ`, 'utf8').includes(`${root}/`)) {
          process.kill(+p, 'SIGKILL')
        }
      } catch {}
    }
  }
  process.exit(code)
}

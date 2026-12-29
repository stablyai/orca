// LAB ONLY: does a process reader outlive its server? node exits.mjs <out.jsonl>; needs slots/final, client params and an SSH key for this user
import { spawn, execFileSync } from 'node:child_process'
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { createConnection } from 'node:net'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { homedir, userInfo } from 'node:os'
const W = import.meta.dirname,
  Q = createRequire(import.meta.url)('./params.cjs'),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  place = (side) => {
    const slot = join(W, 'slots', side)
    return { dir: join(slot, readdirSync(slot).find((d) => d.startsWith('orcad-'))), node: join(slot, 'runtimes', readdirSync(join(slot, 'runtimes')).find((d) => d.startsWith('node-')), 'bin/node') }
  }
// pid -> { ppid, id: pid and start time, args }
const table = () => {
  const m = new Map()
  for (const l of execFileSync('/bin/ps', ['-axww', '-o', 'pid=,ppid=,stat=,lstart=,args='], { encoding: 'utf8', maxBuffer: 1e8 }).split('\n')) {
    const p = l.trim().split(/\s+/)
    if (p.length > 8 && !p[2].startsWith('Z')) {
      m.set(Number(p[0]), { ppid: Number(p[1]), id: `${p[0]} ${p.slice(3, 8).join(' ')}`, args: p.slice(8).join(' ') })
    }
  }
  return m
}
const helpersOf = (t, pid) => [...t.entries()].filter(([, v]) => v.ppid === pid && v.args.includes('/bin/orca-process-query')).map(([p, v]) => ({ pid: p, id: v.id }))
const alive = (t, h) => t.get(h.pid)?.id === h.id
async function boot(name, overSsh, side = 'final') {
  const { dir, node } = place(side)
  const root = join(W, 'runs/exits', name),
    h = join(root, 'h'),
    u = join(root, 'u'),
    bin = join(root, 'bin'),
    repo = join(root, 'repo')
  for (const d of [h, u, bin, repo]) {
    mkdirSync(d, { recursive: true })
  }
  writeFileSync(join(bin, 'kiro-cli'), readFileSync(join(W, 'kiro-cli'), 'utf8').replace(/^#!.*/, `#!${node}`))
  chmodSync(join(bin, 'kiro-cli'), 0o755)
  writeFileSync(join(h, '.bash_profile'), `export PATH='${bin}:/usr/bin:/bin'\n`)
  const env = { HOME: h, USER: 'bench', SHELL: '/bin/bash', PATH: `${bin}:/usr/bin:/bin`, LANG: 'en_US.UTF-8', TERM: 'xterm-256color', ORCA_USER_DATA: u, ORCA_BACKGROUND_LAUNCH: '1', ORCA_TELEMETRY_DISABLED: '1', DO_NOT_TRACK: '1', ORCA_ORCAD_MANAGED_ACTIVATION_ROOT: join(root, 'act') }
  const cmd = [node, '--disable-wasm-trap-handler', '--wasm-max-mem-pages=1024', '--max-semi-space-size=8', join(dir, 'orcad.js'), '--json', '--port', '0']
  const c = overSsh
    ? spawn('/usr/bin/ssh', ['-i', join(W, 'key'), '-o', 'StrictHostKeyChecking=no', '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes', `${userInfo().username}@127.0.0.1`, `cd '${h}' && exec env -i ${Object.entries(env).map(([k, v]) => `'${k}=${v}'`).join(' ')} ${cmd.map((x) => `'${x}'`).join(' ')}`], { stdio: ['ignore', 'pipe', 'pipe'] })
    : spawn(cmd[0], cmd.slice(1), { env, cwd: h, stdio: ['ignore', 'pipe', 'pipe'], detached: true })
  let err = ''
  c.stderr.on('data', (d) => (err = (err + d).slice(-2000)))
  const ready = await new Promise((ok, no) => {
    let o = ''
    c.stdout.on('data', (d) => {
      o += d
      const l = o.split('\n').find((x) => x.includes('orca_server_ready') && x.endsWith('}'))
      if (l) {
        ok(JSON.parse(l))
      }
    })
    c.on('exit', (k) => no(new Error(`${name} exit ${k} ${err}`)))
    setTimeout(() => no(new Error(`${name} never ready ${err}`)), 120000).unref()
  })
  c.removeAllListeners('exit')
  const m = JSON.parse(readFileSync(join(u, 'orca-runtime.json')))
  const rpc = (method, params = null) =>
    new Promise((ok, no) => {
      const s = createConnection(m.transports.find((t) => t.kind === 'unix').endpoint)
      let b = ''
      s.on('error', no)
      s.on('close', () => no(new Error(`${method}: closed`)))
      s.on('connect', () => s.write(`${JSON.stringify({ id: '1', authToken: m.authToken, method, params })}\n`))
      s.on('data', (d) => {
        b += d
        const l = b.endsWith('\n') && b.trim().split('\n').map((x) => JSON.parse(x)).find((x) => !x._keepalive)
        if (l) {
          l.ok ? ok(l.result) : no(new Error(method + JSON.stringify(l.error)))
          s.destroy()
        }
      })
    })
  await rpc('repo.add', { path: repo, kind: 'folder' })
  const wt = (await rpc('worktree.list', {})).worktrees.find((q) => (q.path ?? '').includes(name)).id
  const chat = () =>
    rpc('agentSession.create', Q.structuredAgentSessionCreateParams({ sessionId: randomUUID(), worktree: `id:${wt}`, agent: 'kiro', randomUuid: randomUUID, firstMessage: { clientMessageId: randomUUID(), body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'count please' }] } } }))
  const turns = () => (existsSync(join(h, 'kiro.log')) ? readFileSync(join(h, 'kiro.log'), 'utf8').split('TURN complete').length - 1 : 0)
  return { name, rpc, wt, client: c, pid: m.pid, daemon: ready.health.terminalDaemon.pid, chat, turns }
}
const kill = (pid, signal) => {
  if (!Number.isInteger(pid) || pid < 2) {
    throw new Error(`not a process: ${pid}`)
  }
  try {
    process.kill(pid, signal)
  } catch {}
}
/** Waits until the process is gone, then looks for its helpers 2, 10 and 30 s later. */
const watch = async (pid, helpers) => {
  const t0 = Date.now()
  while (table().has(pid) && Date.now() - t0 < 60000) {
    await sleep(100)
  }
  if (table().has(pid)) {
    return { gone: false }
  }
  const out = { gone: true, tookMs: Date.now() - t0, left: {} }
  let at = 0
  for (const s of [2, 10, 30]) {
    await sleep((s - at) * 1000)
    at = s
    const t = table()
    out.left[s] = helpers.filter((h) => alive(t, h)).length
  }
  return out
}
const OUT = process.argv[2]
async function one(way, i) {
  const x = await boot(`${way}-${i}`, way === 'cut')
  const making = Promise.all([1, 2, 3, 4, 5].map(() => x.chat())).catch(() => {})
  if (way === 'busy') {
    for (let k = 0; k < 400 && !helpersOf(table(), x.pid).length; k++) {
      await sleep(10)
    }
  } else {
    await making
    for (let k = 0; k < 120 && x.turns() < 5; k++) {
      await sleep(250)
    }
  }
  let t = table()
  let helpers = helpersOf(t, x.pid)
  const row = { way, i, turns: x.turns(), helpers: helpers.length }
  if (way === 'cut') {
    kill(x.client.pid, 'SIGKILL')
    await sleep(30000)
    t = table()
    row.serverSurvivedCut = t.has(x.pid)
    if (row.serverSurvivedCut) {
      const now = helpersOf(t, x.pid)
      row.afterCut = { helpers: now.length, old: helpers.filter((h) => alive(t, h)).length }
      await x.chat().catch(() => {})
      await sleep(500)
      helpers = helpersOf(table(), x.pid)
      row.helpers = helpers.length
      kill(x.pid, 'SIGKILL')
    }
  } else {
    kill(x.pid, way === 'stop' ? 'SIGTERM' : 'SIGKILL')
  }
  Object.assign(row, await watch(x.pid, helpers))
  t = table()
  if (t.has(x.daemon)) {
    const theirs = helpersOf(t, x.daemon)
    kill(x.daemon, 'SIGKILL')
    row.daemon = { helpers: theirs.length, ...(await watch(x.daemon, theirs)) }
  }
  x.client.kill('SIGKILL')
  appendFileSync(OUT, `${JSON.stringify(row)}\n`)
  console.log(JSON.stringify(row))
}
/** The terminal daemon, kept alive by two terminals: does its own helper outlive it? The server is killed first. */
async function daemonOne(way, i) {
  const x = await boot(`${way}-${i}`, false)
  const row = { way, i, terminals: 0, daemonAliveAtStart: table().has(x.daemon) }
  const handles = []
  for (let k = 0; k < 2; k++) {
    handles.push((await x.rpc('terminal.create', { worktree: `id:${x.wt}` })).terminal.handle)
  }
  row.terminals = handles.length
  const poke = async () => {
    for (const h of handles) {
      await x.rpc('terminal.send', { terminal: h, text: 'sleep 1', enter: true }).catch((e) => (row.sendErr = e.message.slice(0, 200)))
    }
    await x.rpc('terminal.list', {}).catch(() => {})
  }
  let helpers = []
  for (let k = 0; k < 60 && !helpers.length; k++) {
    if (k % 8 === 0) {
      await poke()
    }
    await sleep(250)
    helpers = helpersOf(table(), x.daemon)
  }
  kill(x.pid, 'SIGKILL')
  await sleep(500)
  const t = table()
  row.serverGone = !t.has(x.pid)
  row.daemonSurvived = t.has(x.daemon)
  helpers = helpersOf(t, x.daemon)
  row.helpers = helpers.length
  if (row.daemonSurvived) {
    kill(x.daemon, way === 'daemonstop' ? 'SIGTERM' : 'SIGKILL')
    Object.assign(row, await watch(x.daemon, helpers))
  }
  appendFileSync(OUT, `${JSON.stringify(row)}\n`)
  console.log(JSON.stringify(row))
}
/** Signal to process gone, both sides at the same moment. */
if (process.env.STOPTIME) {
  for (const [way, wait] of [['now', 0], ['idle', 240000]]) {
    for (let b = 0; b < 5; b++) {
      const xs = await Promise.all(['before', 'final', 'before', 'final', 'before', 'final'].map(async (side, i) => {
        const x = await boot(`${way}-${b}-${i}`, false, side)
        await Promise.all([1, 2, 3, 4, 5].map(() => x.chat())).catch(() => {})
        for (let k = 0; k < 360 && x.turns() < 5; k++) {
          await sleep(250)
        }
        return { x, side }
      }))
      await sleep(wait)
      await Promise.all(xs.map(async ({ x, side }) => {
        const row = { way, b, side, turns: x.turns() }
        const t0 = Date.now()
        const gone = new Promise((r) => x.client.once('exit', (code, signal) => r({ code, signal })))
        kill(x.pid, 'SIGTERM')
        const end = await Promise.race([gone, sleep(60000)])
        Object.assign(row, { samePid: x.pid === x.client.pid, stopMs: end ? Date.now() - t0 : null, ...end })
        appendFileSync(OUT, `${JSON.stringify(row)}\n`)
        console.log(JSON.stringify(row))
      }))
      try {
        execFileSync('/usr/bin/pkill', ['-9', '-f', `${join(W, 'runs/exits')}/`])
      } catch {}
      await sleep(1000)
      rmSync(join(W, 'runs/exits'), { recursive: true, force: true, maxRetries: 5 })
    }
  }
  process.exit(0)
}
for (const way of process.env.DAEMON ? ['daemonkill', 'daemonstop'] : ['stop', 'kill', 'busy', 'cut']) {
  for (const batch of [[1, 2, 3, 4, 5], [6, 7, 8, 9, 10]]) {
    await Promise.all(batch.map((i) => (process.env.DAEMON ? daemonOne : one)(way, i).catch((e) => {
      appendFileSync(OUT, `${JSON.stringify({ way, i, err: e.message.slice(0, 500) })}\n`)
      console.log('EXIT TEST ERROR', way, i, e.message)
    })))
    try {
      execFileSync('/usr/bin/pkill', ['-9', '-f', `${join(W, 'runs/exits')}/`])
    } catch {}
    await sleep(1000)
    rmSync(join(W, 'runs/exits'), { recursive: true, force: true, maxRetries: 5 })
  }
}
console.log('helpers anywhere at the end', [...table().values()].filter((v) => v.args.includes('/bin/orca-process-query')).length, homedir())
process.exit(0)

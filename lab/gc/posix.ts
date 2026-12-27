// LAB ONLY, disposable CI machine: does an update delete the folder an older live terminal daemon runs from? LABEL=before|after
import * as fs from 'node:fs'
import { join } from 'node:path'
import { homedir, userInfo } from 'node:os'
import { randomUUID } from 'node:crypto'
import { createConnection } from 'node:net'
import { execFileSync, spawnSync } from 'node:child_process'
import { setAppEnvironment } from '@@/shared/app-lifecycle/app-environment'
import { SshConnection } from '@@/main/ssh/connection/ssh-connection'
import { resolveOrcadRemoteContext } from '@@/main/managed-server/install/orcad-remote-context'
import {
  managedOrcadSlot,
  managedOrcadDeployPolicy
} from '@@/main/managed-server/lifecycle/orcad-managed-runtime-context'
import { deployOrcad } from '@@/main/managed-server/install/orcad-remote-deploy'
import {
  ensureManagedOrcadServing,
  forgetManagedOrcadServingVerdict
} from '@@/main/managed-server/lifecycle/orcad-managed-serving'
import { materializeOrcadArtifact } from '@@/main/orcad/artifact-slots/orcad-artifact-materializer'
import {
  pruneManagedOrcadVersions,
  probeOrcadSlotReadiness
} from '@@/main/managed-server/lifecycle/orcad-managed-version-gc'
type J = ReturnType<typeof JSON.parse>
if (!process.env.GITHUB_ACTIONS) {
  process.exit(9)
}
const LABEL = process.env.LABEL!,
  fixed = LABEL === 'after',
  H = homedir(),
  ud = join(H, '.orca'),
  R = join(H, '.orca-remote'),
  LAB = process.env.LAB!,
  proj = join(H, 'proj')
fs.mkdirSync(join(LAB, 'app'), { recursive: true })
const T0 = Date.now()
const say = (...a: unknown[]) =>
  console.log(((Date.now() - T0) / 1000).toFixed(1).padStart(6), LABEL, ...a)
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const until = async <T>(n: string, f: () => Promise<T> | T, ms = 40000): Promise<T> => {
  const e = Date.now() + ms
  let last: J
  while (Date.now() < e) {
    try {
      const v = await f()
      if (v) {
        return v
      }
    } catch (x) {
      last = x
    }
    await sleep(300)
  }
  throw new Error(`timeout: ${n} ${last?.message ?? ''}`)
}
let bad = 0,
  good = 0
const check = async (n: string, f: () => unknown): Promise<J> => {
  const t = Date.now()
  try {
    const r = await f()
    good++
    say(`PASS ${n}`, `${Date.now() - t} ms`, JSON.stringify(r ?? '').slice(0, 900))
    return r
  } catch (e: J) {
    bad++
    say(`FAIL ${n}`, String(e.stack).slice(0, 1500))
    return null
  }
}
const need = (c: unknown, m: string) => {
  if (!c) {
    throw new Error(m)
  }
}
const meta = () => JSON.parse(fs.readFileSync(join(ud, 'orca-runtime.json'), 'utf8'))
const rpc = (method: string, params: J = null, ms = 20000): Promise<J> =>
  new Promise((ok, no) => {
    const m = meta(),
      s = createConnection(m.transports.find((t: J) => t.kind === 'unix').endpoint)
    let b = ''
    const t = setTimeout(() => (s.destroy(), no(new Error(`timeout ${method}`))), ms)
    s.on('connect', () =>
      s.write(`${JSON.stringify({ id: randomUUID(), authToken: m.authToken, method, params })}\n`)
    )
    s.on('error', (e) => (clearTimeout(t), no(e)))
    s.on('data', (d) => {
      b += d
      const l = b.split('\n')
      b = l.pop()!
      for (const x of l.map((y) => JSON.parse(y))) {
        if (!x._keepalive) {
          clearTimeout(t)
          s.destroy()
          return x.ok ? ok(x.result) : no(new Error(`${method} ${JSON.stringify(x.error)}`))
        }
      }
    })
  })
const tail = async (t: string) =>
  JSON.stringify((await rpc('terminal.read', { terminal: t })).terminal.tail)
const send = (t: string, text: string, enter = true) =>
  rpc('terminal.send', { terminal: t, text, enter })
const pids: Record<string, number> = {}
const create = async (name: string) => {
  const known = new Set((await rpc('terminal.list', {})).terminals.map((t: J) => t.handle))
  fs.mkdirSync(proj, { recursive: true })
  await rpc('repo.add', { path: proj, kind: 'folder' }).catch(() => {})
  const w = (await rpc('worktree.list', {})).worktrees[0].id
  const t = (await rpc('terminal.create', { worktree: `id:${w}` })).terminal.handle
  need(!known.has(t), 'not a new terminal')
  await sleep(2500)
  await send(t, `export KEEP=alive$((40+2)); echo "PID_$$"`)
  pids[name] = Number(await until('shell', async () => /PID_(\d+)/.exec(await tail(t))?.[1]))
  return { shell: pids[name] }
}
/** Types into every terminal and returns the one whose shell is still `name`'s. */
const find = async (name: string) => {
  const n = Math.floor(Math.random() * 1e6)
  return until(`same shell ${name}`, async () => {
    const all = (await rpc('terminal.list', {})).terminals
    for (const t of all) {
      await send(t.handle, `echo "K${n}_$KEEP"_P_$$`).catch(() => {})
    }
    await sleep(700)
    for (const t of all) {
      if ((await tail(t.handle).catch(() => '')).includes(`K${n}_alive42_P_${pids[name]}`)) {
        return t.handle as string
      }
    }
  })
}
const procs = () =>
  execFileSync('ps', ['-ww', '-axo', 'pid=,ppid=,args='], { encoding: 'utf8', maxBuffer: 1 << 26 })
    .split('\n')
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
    .filter(Boolean)
    .map((m) => ({ pid: Number(m![1]), ppid: Number(m![2]), cmd: m![3]! }))
const daemons = () =>
  procs()
    .map((p) => ({ ...p, from: /(orcad-\d[^/]*)\/daemon-entry\.js/.exec(p.cmd)?.[1] }))
    .filter((p) => p.from && /^\S*node\S* /.test(p.cmd))
const slots = () => fs.readdirSync(R).filter((n) => /^orcad-\d/.test(n))
const active = () => JSON.parse(fs.readFileSync(join(R, 'orcad-active.json'), 'utf8')).active
let appVersion = ''
setAppEnvironment({
  getPath: (n) => (n === 'userData' ? join(LAB, 'app') : LAB),
  getAppPath: () => LAB,
  getVersion: () => appVersion,
  isPackaged: () => false,
  onWillQuit: () => {},
  exit: () => {},
  getAppMetrics: () => []
})
const target = {
  id: 'lab',
  label: 'lab',
  host: '127.0.0.1',
  port: Number(process.env.SSH_PORT),
  username: userInfo().username,
  identityFile: process.env.SSH_KEY!,
  identitiesOnly: true,
  source: 'manual' as const
}
const connection = new SshConnection(target as never, { onStateChange: () => {} })
let execs = 0
const exec = connection.exec.bind(connection)
connection.exec = ((...a: Parameters<typeof exec>) => (execs++, exec(...a))) as never
const port = 20000 + (process.pid % 20000)
const context = () => resolveOrcadRemoteContext(target as never, connection as never)
const prune = async () => {
  const c = await context(),
    slot = managedOrcadSlot(c as never, port),
    readiness = await probeOrcadSlotReadiness(slot, active()),
    d = readiness.health?.terminalDaemon,
    before = slots()
  execs = 0
  const t = Date.now()
  const pruned = await pruneManagedOrcadVersions({
    slot,
    serverTarget: c.serverTarget,
    activeVersion: active(),
    readiness
  } as never)
  const r = {
    reported: [d?.state, d?.buildVersion, d?.protocolVersion],
    running: daemons().map((p) => [p.pid, p.from]),
    pruned,
    remoteCommands: execs,
    ms: Date.now() - t,
    before,
    after: fs.readdirSync(R).filter((n) => /^orcad-\d/.test(n))
  }
  say('prune', JSON.stringify(r))
  return r
}
const seen = new Set<string>()
const update = async (v: string) => {
  appVersion = v
  process.env.ORCA_ORCAD_TEMPLATE_PATH = join(LAB, 'tpl', `${v}-node`)
  const c = await context()
  const none = { liveSessions: 0, startedSinceActivation: 0, daemonProtocolVersion: null }
  const result = await deployOrcad({
    ...managedOrcadSlot(c as never, port),
    localOrcadDir: await materializeOrcadArtifact(c.serverTarget, {}),
    target: c.serverTarget,
    ...managedOrcadDeployPolicy(c as never, v, 'update'),
    census: none,
    recountCensus: async () => none,
    appVersion: v
  } as never)
  say('deploy', v, JSON.stringify(result).slice(0, 400))
  need(
    active() === (result as J).fullVersion && !seen.has(active()),
    `active is ${active()}, seen ${[...seen]}`
  )
  seen.add(active())
  await until('server up', () => rpc('status.get'))
  return prune()
}
const intact = (n: string) =>
  fs.existsSync(join(R, n, 'daemon-entry.js')) && fs.existsSync(join(R, n, 'node_modules'))
/** Terminal steps only, against a server that already runs. */
const dry = async () => {
  await check('create old', () => create('old'))
  await check('create second', () => create('second'))
  await check('daemons', () => daemons())
  await check('find old', () => find('old'))
  await check('ctrl+c', async () => {
    const t = await find('old')
    await send(t, 'sleep 300')
    await sleep(1000)
    await send(t, '\x03', false)
    await sleep(300)
    await send(t, 'echo C_$((50+5))_$$')
    await until('prompt', async () => (await tail(t)).includes(`C_55_${pids.old}`))
  })
  await check('close', async () => {
    await rpc('terminal.close', { terminal: await find('old') })
    await until('shell gone', () => !procs().some((p) => p.pid === pids.old), 30000)
  })
  await check('find second', () => find('second'))
}
const main = async () => {
  if (process.env.DRY) {
    return dry()
  }
  await connection.connect()
  say('SSH_LOGIN_OK as', target.username, process.platform, process.arch)
  await check('install and open a terminal', async () => {
    await update('1.4.990')
    return create('old')
  })
  const origin = `orcad-${active()}`
  const oldDaemon = daemons().find((p) => p.from === origin)?.pid
  await check('second version starts its own daemon', async () => {
    await update('1.4.993')
    await create('second')
    const d = daemons()
    need(d.length === 2 && oldDaemon, JSON.stringify(d))
    need(intact(origin), 'gone after one update')
    return d.map((p) => p.cmd.slice(0, 400))
  })
  const dummy = join(R, 'orcad-0.0.1+0123456789ab')
  fs.mkdirSync(dummy)
  fs.writeFileSync(join(dummy, '.install-complete'), '')
  if (fixed) {
    await check('an unreadable daemon record keeps everything', async () => {
      const f = join(ud, 'daemon', 'daemon-v70.pid')
      fs.writeFileSync(f, '{"pid":1}', { mode: 0o000 })
      const r = await prune()
      fs.rmSync(f, { force: true })
      need(fs.existsSync(dummy) && r.pruned === false, 'removed or reported clean')
      return r.pruned
    })
  }
  const third = await check('third version is installed', () => update('1.4.994'))
  await check('an unused folder is removed', () => need(!fs.existsSync(dummy), 'still there'))
  await check('the old daemon still runs', () =>
    need(
      third.running.some(([p]: [number]) => p === oldDaemon),
      'gone'
    )
  )
  await check('its folder is kept', () => {
    need(intact(origin), `${origin} was removed`)
    need(third.pruned === false, 'reported clean, so it would never be looked at again')
  })
  const nodeRuntimes = fs.readdirSync(join(R, 'runtimes'))
  say('runtimes', nodeRuntimes.join(' '))
  const use = async (when: string) => {
    await check(`old terminal: same shell ${when}`, () => find('old'))
    await check(`old terminal: Ctrl+C ${when}`, async () => {
      const t = await find('old')
      await send(t, 'sleep 300')
      await sleep(1000)
      await send(t, '\x03', false)
      const n = Math.floor(Math.random() * 1e6)
      await sleep(300)
      await send(t, `echo C${n}_$((50+5))_$$`)
      await until('prompt', async () => (await tail(t)).includes(`C${n}_55_${pids.old}`))
    })
  }
  await use('after the third version')
  const server = meta().pid
  process.kill(server, 'SIGKILL')
  await until('server dead', () => !procs().some((p) => p.pid === server))
  forgetManagedOrcadServingVerdict('env')
  const v = await ensureManagedOrcadServing({
    environment: { id: 'env', name: 'lab' } as never,
    target: target as never,
    connection: connection as never,
    remotePort: port,
    probe: () =>
      rpc('status.get', null, 4000).then(
        () => true,
        () => false
      )
  } as never)
  say('server restarted', server, '->', meta().pid, JSON.stringify(v).slice(0, 300))
  need(meta().pid !== server, 'server did not restart')
  await use('after a server restart')
  await check('old terminal closes', async () => {
    const t = await find('old')
    await rpc('terminal.close', { terminal: t })
    await until('shell gone', () => !procs().some((p) => p.pid === pids.old), 30000)
  })
  // The terminal host is a process of its own, and newer daemons may share the old folder's.
  const fromOrigin = () => procs().filter((p) => p.cmd.includes(`/${origin}/`))
  const list = () => JSON.stringify(fromOrigin().map((p) => [p.pid, p.cmd.slice(0, 220)]))
  await check('the newer terminal is unharmed', () => find('second'))
  const alone = await until('idle', () => fromOrigin().length === 0, 60000).catch(() => false)
  say('nothing runs from the old folder within 60 s:', alone, list())
  if (!alone) {
    await prune()
    if (fixed) {
      await check('the folder stays while anything still runs from it', () =>
        need(intact(origin), 'removed')
      )
    }
    const daemon = fromOrigin().find((p) => p.pid === oldDaemon)
    if (daemon) {
      process.kill(daemon.pid, 'SIGTERM')
      await until('old daemon gone', () => !fromOrigin().some((p) => p.pid === oldDaemon), 20000)
    }
    say('after the old daemon ended:', list())
    for (const p of fromOrigin()) {
      process.kill(p.pid, 'SIGTERM')
    }
    await until('old folder idle', () => fromOrigin().length === 0, 20000)
  }
  await check('its folder is removed once nothing runs from it', async () => {
    const r = await prune()
    need(!fs.existsSync(join(R, origin)), 'still there')
    const again = await prune()
    say('CLEAN_CONNECT remote commands', again.remoteCommands)
    return { pruned: r.pruned, again: again.pruned, left: slots() }
  })
  for (const p of procs().filter((x) => x.cmd.includes('.orca-remote/'))) {
    say('left running', p.pid, p.cmd.slice(0, 200))
  }
}
setInterval(() => {}, 1000)
try {
  await main()
} catch (e: J) {
  bad++
  say('FAIL aborted', String(e.stack).slice(0, 2500))
}
const EXPECT = fixed ? 14 : 12
say(`RESULT good=${good} bad=${bad}`)
await connection.disconnect().catch(() => {})
spawnSync('pkill', ['-9', '-f', '[.]orca-remote/'])
process.exit(fixed ? (bad || good < EXPECT ? 1 : 0) : 0)

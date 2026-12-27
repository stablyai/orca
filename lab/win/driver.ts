// LAB ONLY. node driver.mjs <case>
import * as fs from 'node:fs'
import { join } from 'node:path'
import {
  pruneManagedOrcadVersions,
  probeOrcadSlotReadiness
} from '@@/main/managed-server/lifecycle/orcad-managed-version-gc'
import { managedOrcadSlot } from '@@/main/managed-server/lifecycle/orcad-managed-runtime-context'
import * as h from './host'
const { say, remote, census, kindOf, daemons, serving, deploy, connect, kill, offer, R, ps } = h
const name = process.argv[2]!
setInterval(() => {}, 1000)
let bad = 0,
  good = 0
const check = async (n: string, f: () => unknown) => {
  const t = Date.now()
  try {
    const r = await f()
    good++
    say(`PASS ${name} ${n}`, `${Date.now() - t} ms`, JSON.stringify(r ?? '').slice(0, 500))
    return r as h.J
  } catch (e: h.J) {
    bad++
    say(`FAIL ${name} ${n}`, String(e.stack).slice(0, 1500))
    return null
  }
}
const need = (c: unknown, m: string) => {
  if (!c) {
    throw new Error(m)
  }
}
const MB = (n: number) => Math.round(n / 1e5) / 10
const tree = () => {
  const c = census(),
    rows = c.map((p) => ({
      pid: p.id,
      ppid: p.ppid,
      s: p.s,
      kind: kindOf(p).replace(h.home, '~'),
      priv: MB(p.priv),
      pws: MB(p.pws),
      ws: MB(p.ws),
      cmd: p.cmd.replaceAll(h.home, '~').slice(-150)
    }))
  for (const r of rows) {
    say('  proc', JSON.stringify(r))
  }
  return c
}
const everything = async (daemon: string) => {
  await check('project and terminal', () => remote('create'))
  await check('terminal daemon runtime', () => {
    const d = daemons()
    need(d.length === 1 && kindOf(d[0]) === daemon, `daemons ${JSON.stringify(d)}`)
    return { daemon, pid: d[0]!.id }
  })
  await check('same shell', () => remote('check'))
  for (const c of ['unicode', 'burst', 'ctrlc', 'watch', 'search', 'chat', 'browser']) {
    await check(c, () => remote(c))
  }
}
const survive = async (kind: string) => {
  await check('survives SSH disconnect and sshd restart', async () => {
    const p = await serving(kind)
    await h.connection.disconnect()
    ps('Restart-Service sshd -Force; Start-Sleep 5')
    const q = census().find((x) => x.id === p.id)
    need(q && kindOf(q) === kind, 'server died with the session')
    await h.newConnection()
    const v = await connect()
    need((await serving(kind)).id === p.id, 'server was replaced')
    remote('check')
    return { pid: p.id, verdict: v.state }
  })
}
const relaunch = async (kind: string) => {
  await check('killed server comes back, same shell', async () => {
    const p = await serving(kind)
    await kill(p.id)
    await connect()
    const q = await serving(kind)
    need(q.id !== p.id, 'not replaced')
    return remote('check')
  })
}
const update = async (kind: string, self: boolean) => {
  await check('update with an open terminal', async () => {
    offer('1.4.991', kind === 'bun')
    const r = await deploy(self)
    await serving(kind)
    return { outcome: r.outcome, ...remote('check') }
  })
  await check('prune old slots', async () => {
    const c = await h.context(),
      slot = managedOrcadSlot(c as never, h.port),
      readiness = await probeOrcadSlotReadiness(slot, h.active())
    const before = fs.readdirSync(R).filter((n) => /^orcad-\d/.test(n))
    const ok = await pruneManagedOrcadVersions({
      slot,
      serverTarget: c.serverTarget,
      activeVersion: h.active(),
      readiness
    } as never)
    const left = fs.readdirSync(R).filter((n) => /^orcad-\d/.test(n))
    await serving(kind)
    remote('check')
    for (const p of h.verdict().pairs ?? []) {
      need(left.includes(`orcad-${p.node}`), `partner ${p.node} pruned, left ${left}`)
    }
    return { ok, before, left, pairs: h.verdict().pairs }
  })
}
const stopAndUnlock = async (kind: string) => {
  await check('graceful stop frees the exe', async () => {
    const p = await serving(kind)
    const dir = join(R, `orcad-${h.active()}`)
    let locked = false
    try {
      fs.unlinkSync(p.path)
    } catch (e: h.J) {
      locked = true
      say('delete of the running exe:', e.code)
    }
    need(locked, 'the running exe could be deleted')
    const r = await h.stop(p.id)
    need(/stopped/i.test(String(r)), `stop said ${r}`)
    need(!census().some((x) => x.id === p.id), 'still running')
    need(daemons().length === 1, 'the terminal daemon went with it')
    if (kind === 'bun') {
      fs.renameSync(p.path, `${p.path}.x`)
      fs.renameSync(`${p.path}.x`, p.path)
    }
    const log = fs.readdirSync(dir).filter((n) => /log|err|out/i.test(n))
    await connect()
    await serving(kind)
    remote('check')
    return { stop: r, log }
  })
}
const full = async (arm: 'node' | 'bunself' | 'bunpair') => {
  const kind = arm === 'node' ? 'node' : 'bun',
    self = arm === 'bunself'
  offer('1.4.990', kind === 'bun')
  const first = await check('install and start', async () => {
    const r = await deploy(self)
    const p = await serving(kind)
    need(arm !== 'bunpair' || h.verdict().pairs?.length === 1, 'no Node partner recorded')
    const aot = fs.existsSync(join(R, `orcad-${h.active()}`, '.aot'))
      ? fs.readFileSync(join(R, `orcad-${h.active()}`, '.aot'), 'utf8').trim()
      : null
    need(kind === 'node' || aot === '1', `aot=${aot}`)
    const s = remote('status')
    need(s.user.toLowerCase() === h.user, 'wrong user')
    const zone = ps(`(Get-Item '${p.path}' -Stream * | % Stream) -join ','`)
    return { outcome: r.outcome, aot, transports: s.meta.transports, streams: zone, session: p.s }
  })
  if (!first) {
    tree()
    return
  }
  await everything(arm === 'bunself' ? 'bun' : 'node')
  tree()
  await survive(kind)
  await relaunch(kind)
  await update(kind, self)
  await stopAndUnlock(kind)
  tree()
}
const swap = (dir: string, text: Buffer) => {
  const f = join(dir, 'orcad.exe')
  fs.renameSync(f, `${f}.real`)
  fs.writeFileSync(f, text)
}
const switches = async () => {
  offer('1.4.990', false)
  await check('Node host with an open terminal', async () => {
    await deploy()
    await serving('node')
    return remote('create')
  })
  await check('Node to Bun keeps the shell', async () => {
    offer('1.4.990', true)
    await deploy()
    await serving('bun')
    return remote('check')
  })
  await check('Bun back to Node keeps the shell', async () => {
    offer('1.4.991', false)
    await deploy()
    await serving('node')
    return remote('check')
  })
  await check('and to Bun again', async () => {
    offer('1.4.991', true)
    await deploy()
    await serving('bun')
    return remote('check')
  })
  await check('repeated crashes end on Node', async () => {
    let k = 'bun',
      n = 0
    for (; n < 5 && k === 'bun'; n++) {
      const pid = remote('status').meta.pid
      await kill(pid)
      await connect(n + 1)
      const q = await until(() => remote('status').meta.pid)
      k = kindOf(census().find((x) => x.id === q))
      say('now on', k)
      remote('check')
    }
    need(k === 'node', `still ${k} after ${n} kills`)
    need(h.verdict().failed, 'not remembered')
    return { kills: n, failed: h.verdict().failed }
  })
  await check('stays on Node', async () => {
    await deploy()
    await serving('node')
    return remote('check')
  })
}
const until = <T>(f: () => T) => h.until('answer', f, 60000)
const broken = async () => {
  offer('1.4.990', true)
  await check('Bun with an open terminal', async () => {
    await deploy()
    await serving('bun')
    return remote('create')
  })
  await check('an exe that cannot start ends on Node', async () => {
    const p = await serving('bun')
    await kill(p.id)
    swap(join(R, `orcad-${h.active()}`), Buffer.from('not a program'))
    for (let i = 1; i <= 4; i++) {
      if ((await connect(i)).state === 'started') {
        break
      }
    }
    await serving('node')
    return { ...remote('check'), failed: h.verdict().failed }
  })
  await check('a missing exe (antivirus quarantine) ends on Node', async () => {
    offer('1.4.991', true)
    await deploy()
    const v = h.verdict()
    say(
      'after offering the next build',
      kindOf(census().find((x) => x.id === remote('status').meta.pid)),
      JSON.stringify(v)
    )
    const p = census().find((x) => x.id === remote('status').meta.pid)!
    need(kindOf(p) === 'bun', 'the next build was not started')
    await kill(p.id)
    fs.renameSync(p.path, `${p.path}.gone`)
    for (let i = 1; i <= 4; i++) {
      if ((await connect(i)).state === 'started') {
        break
      }
    }
    await serving('node')
    return { ...remote('check'), failed: h.verdict().failed }
  })
}
const measure = async () => {
  const snap = (label: string) => {
    const c = census(),
      pid = remote('status').meta.pid,
      byParent = (id: number): h.P[] =>
        c.filter((p) => p.ppid === id).flatMap((p) => [p, ...byParent(p.id)])
    const d = daemons(c)[0],
      server = c.find((p) => p.id === pid)!,
      kids = byParent(pid).filter((p) => p.id !== d?.id && p.ppid !== d?.id)
    const f = (l: h.P[]) => ({
      commit: MB(l.reduce((a, p) => a + p.priv, 0)),
      privateWs: MB(l.reduce((a, p) => a + p.pws, 0)),
      totalWs: MB(l.reduce((a, p) => a + p.ws, 0)),
      n: l.length
    })
    say(
      'MEM',
      JSON.stringify({
        label,
        server: f([server]),
        withChildren: f([server, ...kids]),
        daemon: d && { on: kindOf(d), ...f([d]) },
        kids: kids.map((p) => `${p.name} ${p.cmd.slice(-60)}`)
      })
    )
  }
  let first = true
  for (let round = 1; round <= 3; round++) {
    for (const kind of ['node', 'bun']) {
      offer('1.4.990', kind === 'bun')
      await check(`round ${round} ${kind}`, async () => {
        await deploy()
        await serving(kind)
        if (first) {
          remote('create')
          first = false
        }
        remote('check')
        const cc = join(R, `orcad-${h.active()}`, '.orcad-compile-cache')
        say(
          'compile cache files',
          kind,
          fs.existsSync(cc) ? fs.readdirSync(cc, { recursive: true }).length : 0
        )
        await h.sleep(60000)
        snap(`${kind} r${round} idle 60 s, one terminal`)
        remote('burst')
        remote('search')
        remote('watch')
        await h.sleep(30000)
        snap(`${kind} r${round} 30 s after work`)
        return remote('check')
      })
    }
  }
  tree()
  await startTimes()
}
const startTimes = async () => {
  await check('start time', () => {
    const v = h.verdict().pairs[0]
    const r = remote('startup', { node: v.node, bun: v.bun, n: 10 }, 900000)
    for (const [k, x] of Object.entries(r)) {
      say('START', k, JSON.stringify(x))
    }
    return Object.keys(r)
  })
}
const startup = async () => {
  offer('1.4.990', true)
  await check('install', async () => {
    await deploy()
    await serving('bun')
    return remote('create')
  })
  await startTimes()
}
const slots = () => fs.readdirSync(R).filter((n) => /^orcad-\d/.test(n))
const updateNode = async (v: string) => {
  offer(v, false)
  await deploy()
  await serving('node')
  return prune(v)
}
const prune = async (v = 'none') => {
  const c = await h.context(),
    slot = managedOrcadSlot(c as never, h.port),
    readiness = await probeOrcadSlotReadiness(slot, h.active()),
    d = readiness.health?.terminalDaemon,
    before = slots()
  const pruned = await pruneManagedOrcadVersions({
    slot,
    serverTarget: c.serverTarget,
    activeVersion: h.active(),
    readiness
  } as never)
  const live = daemons().map((p) => /orcad-(\d[^\\/"]*)[\\/]daemon-entry/.exec(p.cmd)?.[1] ?? p.cmd)
  const r = {
    active: h.active(),
    daemonReported: { state: d?.state, version: d?.buildVersion, protocol: d?.protocolVersion },
    daemonsRunFrom: live,
    pruned,
    before,
    after: slots()
  }
  say('update', v, JSON.stringify(r))
  return r
}
/** Today's Node servers only: does an update delete the folder a live terminal daemon runs from? */
const cleanup = async (mode: 'same' | 'older' | 'damaged') => {
  await check('install and open a terminal', async () => {
    const r = await updateNode('1.4.990')
    need(r.daemonsRunFrom.length <= 1, 'more than one daemon')
    return remote('create')
  })
  const origin = `orcad-${h.active()}`
  const intact = (n: string) => {
    const dir = join(R, n)
    return (
      fs.existsSync(join(dir, 'daemon-entry.js')) &&
      fs.existsSync(join(dir, 'node_modules', 'node-pty', 'package.json'))
    )
  }
  await check('first update', async () => {
    const r = await updateNode(mode === 'older' ? '1.4.993' : '1.4.991')
    if (mode === 'older') {
      remote('create', { name: 'second' })
      say('daemons', JSON.stringify(daemons().map((p) => p.cmd.slice(-260))))
      need(daemons().length === 2, 'the newer daemon did not start beside the older one')
    }
    remote('check')
    need(intact(origin), 'folder gone after one update')
    return r
  })
  if (mode === 'damaged') {
    say('damaged', JSON.stringify(remote('pidFiles', { damage: true })))
  }
  const unused = join(R, 'orcad-0.0.1+0123456789ab')
  fs.mkdirSync(unused)
  fs.writeFileSync(join(unused, '.install-complete'), '')
  ps(`icacls '${unused}' /setowner '${h.user}'; icacls '${unused}' /grant '${h.user}:(OI)(CI)F'; exit 0`)
  const second = await check('second update', async () => {
    const r = await updateNode(mode === 'older' ? '1.4.994' : '1.4.992')
    remote('check')
    return r
  })
  await check('the live daemon still has its folder', () => {
    need(
      second?.daemonsRunFrom.some((v: string) => origin === `orcad-${v}`),
      `no daemon runs from ${origin}`
    )
    need(intact(origin), `${origin} was removed; left ${slots()}`)
    return { origin, left: slots() }
  })
  await check('an unused folder is removed', () => need(!fs.existsSync(unused), 'still there'))
  const old = daemons().find((p) => p.cmd.includes(`${origin}\\daemon-entry`))
  await check('the old terminal still closes cleanly', async () => {
    const r = remote('check', { close: true })
    await h.until('shell gone', () => !census().some((p) => p.id === r.sameShell), 30000)
    return r
  })
  if (mode === 'older') {
    const gone = () => !census().some((p) => p.id === old!.id)
    const alone = await h.until('old daemon exits', gone, 45000).catch(() => false)
    say('old daemon exited by itself within 45 s:', alone)
    if (!alone) {
      await kill(old!.id)
    }
    await check('its folder is removed once the daemon is gone', async () => {
      const r = await prune()
      need(!fs.existsSync(join(R, origin)), 'still there')
      return { pruned: r.pruned, again: (await prune()).pruned, left: fs.readdirSync(R) }
    })
    await check('the newer terminal is unharmed', () => remote('check', { name: 'second' }))
  }
  tree()
}
const cases: Record<string, () => Promise<void>> = {
  node: () => full('node'),
  bunself: () => full('bunself'),
  bunpair: () => full('bunpair'),
  switch: switches,
  broken,
  measure,
  startup,
  gcsame: () => cleanup('same'),
  gcolder: () => cleanup('older'),
  gcdamaged: () => cleanup('damaged')
}
const EXPECT: Record<string, number> = {
  node: 16,
  bunself: 16,
  bunpair: 16,
  switch: 6,
  broken: 3,
  measure: 7,
  gcsame: 6,
  gcolder: 8,
  gcdamaged: 6
}
try {
  await Promise.race([
    h.connection.connect(),
    h.sleep(90000).then(() => {
      throw new Error('SSH connect hung')
    })
  ])
  say('SSH connected as', h.user)
  await cases[name]!()
} catch (e: h.J) {
  bad++
  say(`FAIL ${name} aborted`, String(e.stack).slice(0, 2000))
}
if (good !== EXPECT[name]) {
  bad++
}
say(`RESULT ${name} good=${good}/${EXPECT[name]} ${bad ? 'FAIL' : 'PASS'}`)
if (bad) {
  try {
    const d = join(R, `orcad-${h.active()}`)
    for (const n of fs.readdirSync(d).filter((x) => /\.(log|err|out|txt)$|std(out|err)/i.test(x))) {
      say(`--- ${n}`, fs.readFileSync(join(d, n), 'utf8').slice(-2500))
    }
  } catch {}
}
await h.connection.disconnect().catch(() => {})
process.exit(bad ? 1 : 0)

import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { rm } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Duplex, type Readable } from 'node:stream'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as rl from '../claude-accounts/runtime-auth/claude-refresh-lock'
import { withOrcaClaudeChatEntrypoint } from '../../shared/agent-launch/startup/claude-chat-entrypoint'
import * as sup from './provider-process-supervisor'
import { spawnManagedProviderProcess } from './managed-provider-process'
import { spawnProviderProcess } from './provider-process-spawn'
import { DirectProviderChild } from './direct-provider-child'
import { publishProviderOwnership, recoverProviderOwnership } from './provider-ownership-journal'
import { sameProviderProcess, sweepOrphanedProviderGroup } from './provider-group-orphan-guard'
import { parsePsProcessRow, type ProviderProcessRow } from './provider-process-row-read'
import { parseProviderExecProcessRow } from './provider-exec-process-row'

const SOURCE = resolve(__dirname, '../../../native/provider-exec/provider-exec.c')
const rmForce = (p: string) => rm(p, { recursive: true, force: true })
const sock = (s: unknown): Duplex => {
  if (s instanceof Duplex) {
    return s
  }
  throw new Error('sock')
}
const readLine = (s: Readable): Promise<string> =>
  new Promise((done, fail) => {
    let t = ''
    const on = (c: Buffer) => {
      if ((t += c.toString()).includes('\n')) {
        s.off('data', on)
        done(t.slice(0, t.indexOf('\n')))
      }
    }
    s.on('data', on).once('error', fail)
  })
const within = (t0: number, lo: number, hi: number, m = performance.now() - t0) =>
  expect(m >= lo && m < hi).toBe(true)
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex')

describe('claude refresh-lock detection, orphan guard, and Darwin fallback parsers', () => {
  it('honors agentId, entrypoint, basenames, skips win32 lookups, and encodes v2 argv', () => {
    const [cwd, env] = ['/tmp/work dir', { HOME: '/tmp/home', CLAUDE_CONFIG_DIR: 'sub "cfg" café' }]
    const exp = resolve(cwd, 'sub "cfg" café', '.oauth_refresh.lock')
    const winLock = 'C:\\Users\\Ada\\.claude\\.oauth_refresh.lock'
    const rows: [string, Record<string, string>, string | undefined, NodeJS.Platform, unknown][] = [
      ['node', env, 'claude', 'linux', exp],
      ['/usr/bin/claude', env, 'codex', 'linux', undefined],
      ['node', withOrcaClaudeChatEntrypoint(env, 'linux'), undefined, 'linux', exp],
      ['/opt/bin/claude', env, undefined, 'linux', exp],
      ['C:\\bin\\claude.cmd', { userprofile: 'C:\\Users\\Ada' }, undefined, 'win32', winLock],
      ['/usr/bin/claude-code', env, undefined, 'linux', undefined]
    ]
    for (const [cmd, e, id, p, want] of rows) {
      const dir = p === 'win32' ? 'C:\\repo' : cwd
      expect(rl.refreshLockForLaunch(cmd, e, dir, id, p).claudeRefreshLock).toBe(want)
    }
    const homeLock = rl.claudeRefreshLockPath({ HOME: '/tmp/u' }, cwd, 'linux')
    expect(homeLock).toBe('/tmp/u/.claude/.oauth_refresh.lock')
    const spec = (cmd: string, e: Record<string, string>, p: NodeJS.Platform) =>
      sup.createProviderSpawnSpec({ command: cmd, args: ['--print'], cwd: '/tmp/work' }, e, p)
    const c = spec('/usr/bin/claude', { HOME: '/tmp/home' }, 'linux')
    const o = spec('/usr/bin/codex', { HOME: '/tmp/home' }, 'linux')
    expect(c.args[0]).toBe('--cli-input-fd7-refresh-v2')
    expect([c.args[5], c.args[6]]).toEqual(['/tmp/home/.claude/.oauth_refresh.lock', '--'])
    expect([o.args[0], o.claudeRefreshLock]).toEqual(['--cli-input-fd7', undefined])
    for (const width of [100, 1000]) {
      const pairs = Array.from({ length: width }, (_, i) => [`K_${i}`, 'v'])
      const winEnv = { USERPROFILE: 'C:\\Users\\Ada', ...Object.fromEntries(pairs) }
      const mWin = withOrcaClaudeChatEntrypoint(winEnv, 'win32')
      const spy = vi.spyOn(Object, 'keys')
      try {
        const s1 = spec('node.exe', mWin, 'win32')
        const s2 = spec('C:\\bin\\claude.cmd', winEnv, 'win32')
        const len = (v: unknown) => (Array.isArray(v) ? v.length : 0)
        const n = spy.mock.results.reduce((a, r) => a + len(r.value), 0)
        expect([n, s1.args, s2.args]).toEqual([0, ['--print'], ['--print']])
        expect(s1.claudeRefreshLock ?? s2.claudeRefreshLock).toBeUndefined()
      } finally {
        spy.mockRestore()
      }
    }
  })

  it('refuses group kill on conflicting leader identity and parses Darwin fallback zombie rows', async () => {
    type Res = ProviderProcessRow['startResolution']
    const row = (pid: number, ppid: number, startedAt: string, r: Res) =>
      ({ pid, ppid, pgid: pid, startedAt, startResolution: r }) satisfies ProviderProcessRow
    const leader = row(4000, 1, 'clock-tick:100', 'clock-tick')
    const watcher = row(4001, 4000, 'clock-tick:101', 'clock-tick')
    const sent: (NodeJS.Signals | 0)[] = []
    const sweep = (lRow: ProviderProcessRow | null) => {
      const readProcessRow = async (p: number) => (p === 4000 ? lRow : { ...watcher, zombie: true })
      const signalGroup = (_g: number, s: NodeJS.Signals | 0) => void sent.push(s)
      const id = { pgid: 4000, leader, watcher }
      return sweepOrphanedProviderGroup(id, { signalGroup, readProcessRow })
    }
    const c = await sweep({ ...leader, startedAt: 'clock-tick:999' })
    expect([c, sent]).toEqual(['refused', [0]])
    sent.length = 0
    expect([await sweep(null), sent]).toEqual(['killed', [0, 'SIGKILL']])
    const expSec = row(4001, 4000, '2026-12-21T04:00:00.000Z', 'second')
    const expUs = row(4001, 4000, 'microsecond:1700000000:123456', 'microsecond')
    const ok = (e: ProviderProcessRow, r: ReturnType<typeof parsePsProcessRow>) =>
      typeof r === 'object' && r !== null ? `${sameProviderProcess(e, r)}:${!!r.zombie}` : 'bad'
    expect([
      ok(expSec, parsePsProcessRow(4001, ' 4001 4000 4001 -1 S Mon Dec 21 04:00:00 2026\n')),
      ok(expSec, parsePsProcessRow(4001, ' 4001 4000 4001 -1 Z+ Mon Dec 21 04:00:00 2026\n')),
      ok(expUs, parseProviderExecProcessRow(4001, '4001 4000 4001 1700000000 123456 0\n')),
      ok(expUs, parseProviderExecProcessRow(4001, '4001 4000 4001 1700000000 123456\n')),
      ok(expUs, parseProviderExecProcessRow(4001, '4001 4000 4001 1700000000 123456 1\n'))
    ]).toEqual(['true:false', 'true:true', 'true:false', 'true:false', 'true:true'])
  })
})

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
  'native POSIX v2 refresh-lock watcher and session input relay',
  () => {
    let [buildDir, binary, staticBinary, dir, lockPath] = ['', '', '', '', '']
    const rawChildren: ChildProcess[] = []
    const timers: NodeJS.Timeout[] = []
    const after = (ms: number, fn: () => void) => void timers.push(setTimeout(fn, ms))
    beforeAll(() => {
      buildDir = fs.mkdtempSync(join(tmpdir(), 'orca-provider-exec-v2-'))
      binary = join(buildDir, 'orca-provider-exec')
      const base = ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-pthread']
      execFileSync(process.platform === 'darwin' ? 'clang' : 'cc', [...base, SOURCE, '-o', binary])
      if (process.platform === 'linux') {
        staticBinary = join(buildDir, 'orca-provider-exec-static')
        const st = ['-static', SOURCE, '-Wl,--whole-archive', '-lpthread', '-Wl,--no-whole-archive']
        execFileSync('cc', [...base, ...st, '-o', staticBinary])
      }
    })
    beforeEach(() => {
      dir = fs.mkdtempSync(join(tmpdir(), 'orca-refresh-'))
      lockPath = join(dir, '.oauth_refresh.lock')
    })
    afterEach(async () => {
      timers.splice(0).forEach(clearTimeout)
      rawChildren.splice(0).forEach((c) => c.kill('SIGKILL'))
      await rmForce(dir)
    })
    afterAll(() => rmForce(buildDir))
    const nodeEnv = () => ({ ...process.env, ELECTRON_RUN_AS_NODE: '1' })
    const claudeEnv = () =>
      withOrcaClaudeChatEntrypoint({ ...nodeEnv(), CLAUDE_CONFIG_DIR: dir }, process.platform)
    function spawnV2(args: string[], cli: string, extraFd?: number) {
      const p5 = Array<'pipe'>(5).fill('pipe')
      const fds = extraFd === undefined ? [] : [extraFd]
      const stdio: ('ignore' | 'pipe' | number)[] = ['ignore', 'pipe', 'ignore', ...p5, ...fds]
      const argv = ['--cli-input-fd7-refresh-v2', ...args, '--', process.execPath, '-e', cli]
      const child = spawn(binary, argv, { env: nodeEnv(), stdio })
      rawChildren.push(child)
      const [owner, gate, status, outcome, input] = child.stdio.slice(3, 8).map(sock)
      return { child, owner, gate, status, outcome, input, line: () => readLine(child.stdout!) }
    }
    async function readyV2(args: string[], cli: string) {
      const p = spawnV2(args, cli)
      await readLine(p.status)
      p.gate.write('g\n')
      expect(await p.line()).toBe('READY')
      return { ...p, outP: readLine(p.outcome), ownP: readLine(p.owner) }
    }
    async function expectDone(p: { outP: Promise<string>; ownP: Promise<string> }, code: number) {
      expect(JSON.parse(await p.outP)).toEqual({ code, signal: null })
      expect(await p.ownP).toBe('group-absent')
    }
    const cmdFor = (cli: string) => ({ command: process.execPath, args: ['-e', cli], cwd: dir })
    type MOpts = Partial<Parameters<typeof spawnManagedProviderProcess>[1]> & { site: string }
    function spawnManagedV2(cli: string, opts: MOpts) {
      const gracefulExitMs = sup.PROVIDER_SUPERVISOR_MAX_STOP_MS
      const policy = () => ({ gracefulExitMs, forcedExitMs: 1_000, signalSupervisorOnClose: false })
      const base = { allowHost: false, ownerExecutable: binary, inheritedEnv: claudeEnv() }
      const extra = opts.lifetime === 'one-shot' ? opts : { policy, ...opts }
      const managed = spawnManagedProviderProcess(cmdFor(cli), { ...base, ...extra })
      return { managed, line: () => readLine(managed.child.stdout) }
    }
    const spawnDirect = (script: string, stdinEndGraceMs = 700) => {
      const o = { ownerExecutable: binary, stdinEndGraceMs, sigtermGraceMs: 100 }
      const sp = sup.createProviderSpawnSpec(cmdFor(script), claudeEnv(), process.platform, o)
      return spawnProviderProcess(sp, undefined, false)
    }

    it('rejects bad v2 args, clears non-fresh locks, drains 160 KiB, bounds stalled 1 MiB end, and holds late lock on 1 MiB drain', async () => {
      const badA = ['--cli-input-fd7-refresh-v2', '100', '500', 'session', 'stdin-end']
      const bad = spawn(binary, [...badA, 'rel/.lock', '--', '/bin/true'])
      rawChildren.push(bad)
      expect(await new Promise<number | null>((done) => bad.once('exit', done))).toBe(64)
      const cli =
        "process.stdout.write('READY\\n');process.stdin.resume();process.stdin.on('end',()=>{process.stdout.write('EOF_OK\\n');process.exit(23)});process.on('SIGTERM',()=>process.exit(42))"
      for (const m of ['missing', 'stale', 'symlink'] as const) {
        await rmForce(lockPath)
        if (m === 'stale') {
          fs.mkdirSync(lockPath)
          fs.utimesSync(lockPath, 1_000_000, 1_000_000)
        } else if (m === 'symlink') {
          fs.symlinkSync(dir, lockPath)
        }
        const ownerExecutable = m === 'missing' ? staticBinary || binary : binary
        const s = spawnManagedV2(cli, { site: `refresh-clear-${m}`, ownerExecutable })
        const ch = s.managed.child
        const ready = [ch instanceof DirectProviderChild, ch.refreshProtected, await s.line()]
        expect(ready).toEqual([true, true, 'READY'])
        const [eofP, t0] = [s.line(), performance.now()]
        const closed = [(await s.managed.close()).root, s.managed.exitStatus?.code, await eofP]
        expect(closed).toEqual(['exited', 23, 'EOF_OK'])
        within(t0, 0, 600)
      }
      await rmForce(lockPath)
      const slowCli =
        "const h=require('node:crypto').createHash('sha256');let n=0;process.stdout.write('READY\\n');setTimeout(()=>{process.stdin.on('data',c=>{n+=c.length;h.update(c)});process.stdin.on('end',()=>{process.stdout.write(n+':'+h.digest('hex')+'\\n');process.exit(0)})},350)"
      const slow = await readyV2(['1000', '500', 'session', 'stdin-end', lockPath], slowCli)
      const chunks = Array.from({ length: 10 }, (_, i) => Buffer.alloc(16_384, 65 + i))
      slow.input.once('finish', () => slow.owner.write('stdin-end\n'))
      chunks.forEach((c) => slow.input.write(c))
      slow.input.end()
      expect(await slow.line()).toBe(`163840:${sha256(Buffer.concat(chunks))}`)
      await expectDone(slow, 0)
      const stCli = "setInterval(()=>{},1e4);process.on('SIGTERM',()=>{});console.log('READY')"
      const st = spawnDirect(stCli)
      expect(await readLine(st.stdout)).toBe('READY')
      const [tStall, stDone] = [performance.now(), new Promise((d) => st.once('close', d))]
      st.stdin.end(Buffer.alloc(1_048_576, 65))
      await stDone
      within(tStall, 650, 1_800)
      expect([st.groupVerdict, Object.hasOwn(st.stdin, 'end')]).toEqual(['exited', false])
      const lateCli = `const fs=require('node:fs'),h=require('node:crypto').createHash('sha256');let n=0;console.log('READY');setTimeout(()=>{process.stdin.on('data',c=>{n+=c.length;h.update(c)});process.stdin.on('end',()=>{const ex=fs.existsSync(${JSON.stringify(lockPath)});console.log(n+':'+h.digest('hex')+':'+ex);process.exit(ex?42:0)})},300)`
      const late = spawnDirect(lateCli, 900)
      expect(await readLine(late.stdout)).toBe('READY')
      const big = Buffer.alloc(1_048_576, 66)
      const [tLate, lateDone] = [performance.now(), new Promise((d) => late.once('close', d))]
      after(100, () => fs.mkdirSync(lockPath))
      after(550, () => void rmForce(lockPath))
      late.stdin.end(big)
      const lateLine = await readLine(late.stdout)
      within(tLate, 520, 1_500)
      await lateDone
      const res = [lateLine, late.exitCode, late.groupVerdict]
      expect(res).toEqual([`1048576:${sha256(big)}:false`, 0, 'exited'])
    })

    it('holds session EOF/TERM for fresh locks (incl. TERM grace), keeps one-shot direct, cancels early exit', async () => {
      fs.mkdirSync(lockPath)
      const holdCli =
        "let b='';process.stdout.write('READY\\n');process.stdin.on('data',c=>b+=c);process.stdin.on('end',()=>{process.stdout.write('GOT:'+b+'\\n');process.exit(23)});process.on('SIGTERM',()=>process.exit(42))"
      const s = spawnManagedV2(holdCli, { site: 'refresh-hold' })
      expect(await s.line()).toBe('READY')
      const [gotP, t0] = [s.line(), performance.now()]
      s.managed.child.stdin.write('final-frame')
      after(250, () => void rmForce(lockPath))
      const r = (await s.managed.close()).root
      const hold = [r, s.managed.exitStatus?.code, s.managed.child.groupVerdict, await gotP]
      expect(hold).toEqual(['exited', 23, 'exited', 'GOT:final-frame'])
      within(t0, 220, 900)
      const tfCli =
        "setInterval(()=>{},10000);process.stdout.write('READY\\n');process.on('SIGTERM',()=>process.stdout.write('TERM_ACK\\n'));process.stdin.resume();process.stdin.on('end',()=>{process.stdout.write('EOF_LATE\\n');process.exit(23)})"
      const tf = await readyV2(['500', '1500', 'session', 'stdin-end', lockPath], tfCli)
      tf.owner.write('term\n')
      expect(await tf.line()).toBe('TERM_ACK')
      fs.writeFileSync(lockPath, 'fresh-during-term')
      const tTerm = performance.now()
      after(250, () => void rmForce(lockPath))
      tf.input.end()
      expect(await tf.line()).toBe('EOF_LATE')
      within(tTerm, 220, 900)
      await expectDone(tf, 23)
      fs.mkdirSync(lockPath)
      const oneCli =
        "let b='';process.stdin.on('data',c=>b+=c);process.stdin.on('end',()=>{process.stdout.write('ECHO:'+b+'\\n');process.exit(0)})"
      const o = spawnManagedV2(oneCli, { site: 'refresh-oneshot', lifetime: 'one-shot' })
      await o.managed.child.ready
      const [echoP, t1] = [o.line(), performance.now()]
      o.managed.child.stdin.end('hello-oneshot')
      await o.managed.exitPromise
      expect([await echoP, o.managed.exitStatus?.code]).toEqual(['ECHO:hello-oneshot', 0])
      within(t1, 0, 600)
      const earlyCli = "process.stdout.write('READY\\n');setTimeout(()=>process.exit(23),80)"
      const earlyA = ['1000', '1000', 'session', 'stdin-end-and-sigterm', lockPath]
      const early = await readyV2(earlyA, earlyCli)
      const t2 = performance.now()
      early.owner.end()
      await expectDone(early, 23)
      within(t2, 0, 600)
    })

    // Runs two real 1,000 ms native monotonic refresh-lock deadlines back-to-back.
    it('enforces the single 1,000 ms cap across persistent locks, repeated stops, and two-stage grace', async () => {
      fs.writeFileSync(lockPath, 'active-save')
      const cli =
        "setInterval(()=>{},10000);process.stdout.write('READY\\n');process.stdin.resume();process.stdin.on('end',()=>process.stdout.write('EOF_AT\\n'));process.on('SIGTERM',()=>{process.stdout.write('TERM_AT\\n');process.exit(42)})"
      const r1 = await readyV2(['500', '1500', 'session', 'stdin-end-and-sigterm', lockPath], cli)
      const t1 = performance.now()
      r1.input.end()
      r1.owner.write('stdin-end\n')
      after(150, () => r1.owner.write('term\n'))
      after(300, () => r1.owner.write('term-brief\n'))
      const l1 = await r1.line()
      expect(l1 === 'EOF_AT' ? await r1.line() : l1).toBe('TERM_AT')
      within(t1, 900, 1500)
      await expectDone(r1, 42)
      await rmForce(lockPath)
      fs.mkdirSync(lockPath)
      const r2 = await readyV2(['200', '1500', 'session', 'stdin-end', lockPath], cli)
      const t2 = performance.now()
      r2.input.end()
      after(250, () => void rmForce(lockPath))
      expect(await r2.line()).toBe('EOF_AT')
      within(t2, 220, 900)
      fs.mkdirSync(lockPath)
      expect(await r2.line()).toBe('TERM_AT')
      within(t2, 1100, 1650)
      await expectDone(r2, 42)
    }, 20_000)

    it('reaps on watcher death, recovers dead-watcher v2 journals, and leaks no fds or EPIPE stops', async () => {
      fs.writeFileSync(lockPath, 'active-save')
      const wdCli =
        "setInterval(()=>{},12000);process.stdin.resume();process.on('SIGTERM',()=>{});process.stdout.write('READY\\n')"
      const wd = spawnManagedV2(wdCli, { site: 'refresh-watcher-death' })
      expect(await wd.line()).toBe('READY')
      const [dc, tKill] = [wd.managed.child, performance.now()]
      dc.kill('SIGTERM')
      dc.kill('SIGTERM')
      dc.requestNativeClose?.('term-brief')
      after(100, () => process.kill(dc.watcherPid!, 'SIGKILL'))
      await wd.managed.exitPromise
      within(tKill, 0, 2_600)
      expect(dc.groupVerdict).toBe('exited')
      await rmForce(lockPath)
      const [bootId, leakedPath] = ['11111111-2222-3333-4444-555555555555', join(dir, 'leaked.db')]
      fs.writeFileSync(leakedPath, 'secret')
      const leakedFd = fs.openSync(leakedPath, 'r')
      const targetsOf = (pid: number) =>
        fs.readdirSync(`/proc/${pid}/fd`).flatMap((f) => {
          try {
            return [fs.readlinkSync(`/proc/${pid}/fd/${f}`)]
          } catch {
            return []
          }
        })
      const runRec = async (sub: string, body: object, expectLen: number) => {
        const d = join(dir, sub)
        fs.mkdirSync(d, { mode: 0o700 })
        const json = JSON.stringify({ ...body, statePath: resolve(d) })
        fs.writeFileSync(join(d, 'r.json'), json, { mode: 0o600 })
        await recoverProviderOwnership(d, bootId)
        expect(fs.readdirSync(d)).toHaveLength(expectLen)
      }
      const pubV2 = async (p: ReturnType<typeof spawnV2>) => {
        const { leaderPid, watcherPid } = JSON.parse(await readLine(p.status))
        const r = await publishProviderOwnership('', null, leaderPid, watcherPid, p.child.pid!, 2)
        return { leaderPid, watcherPid, identity: r.identity }
      }
      try {
        const isLinux = process.platform === 'linux'
        const dump = isLinux
          ? "JSON.stringify(require('node:fs').readdirSync('/proc/self/fd').flatMap(f=>{try{return[require('node:fs').readlinkSync('/proc/self/fd/'+f)]}catch{return[]}}))"
          : "'[]'"
        const fdCli = `console.log(${dump});process.stdin.destroy();setTimeout(()=>{console.log('STILL_ALIVE');process.exit(0)},180)`
        const p = spawnV2(['50', '500', 'session', 'stdin-end', lockPath], fdCli, leakedFd)
        p.input.on('error', () => {})
        const m1 = await pubV2(p)
        const sr = m1.identity.leader.startResolution
        const owner = { pid: 2, ppid: 1, pgid: 2, startedAt: '0', startResolution: sr }
        const nonce = '22222222-2222-4222-8222-222222222222'
        const rec = { version: 2, nonce, hostname: hostname(), bootId, owner }
        await runRec('j1', { ...rec, ...m1.identity }, 1)
        expect(() => process.kill(m1.leaderPid, 0)).not.toThrow()
        const wTargets = isLinux ? new Set(targetsOf(m1.watcherPid)) : new Set<string>()
        const hTargets = isLinux ? [...targetsOf(p.child.pid!), ...wTargets] : []
        p.gate.write('g\n')
        const lTargets: string[] = JSON.parse(await p.line())
        if (isLinux) {
          expect([...hTargets, ...lTargets]).not.toContain(leakedPath)
          expect(lTargets.filter((t) => /^(?:pipe|socket):/.test(t) && wTargets.has(t))).toEqual([])
        }
        const [outP, ownP] = [readLine(p.outcome), readLine(p.owner)]
        p.input.write('after-close')
        const alive = [await p.line(), JSON.parse(await outP)]
        expect(alive).toEqual(['STILL_ALIVE', { code: 0, signal: null }])
        p.owner.write('leader-exit\n')
        expect(await ownP).toBe('group-absent')
        const orpCli = "setInterval(()=>{},10000);process.stdout.write('ORPHAN\\n')"
        const orp = spawnV2(['50', '500', 'session', 'stdin-end', lockPath], orpCli)
        const m2 = await pubV2(orp)
        orp.gate.write('g\n')
        expect(await orp.line()).toBe('ORPHAN')
        process.kill(m2.watcherPid, 'SIGKILL')
        await new Promise((done) => orp.owner.once('close', done))
        await runRec('j2', { ...rec, ...m2.identity }, 0)
        expect(() => process.kill(-m2.leaderPid, 0)).toThrow()
      } finally {
        fs.closeSync(leakedFd)
      }
    })
  }
)

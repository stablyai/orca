import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import * as fs from 'node:fs'
import { rm } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Duplex, type Readable } from 'node:stream'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import {
  claudeRefreshLockPath,
  refreshLockForLaunch
} from '../claude-accounts/runtime-auth/claude-refresh-lock'
import { withOrcaClaudeChatEntrypoint } from '../../shared/agent-launch/startup/claude-chat-entrypoint'
import {
  createProviderSpawnSpec,
  PROVIDER_SUPERVISOR_MAX_STOP_MS
} from './provider-process-supervisor'
import { spawnManagedProviderProcess } from './managed-provider-process'
import { DirectProviderChild } from './direct-provider-child'
import { publishProviderOwnership, recoverProviderOwnership } from './provider-ownership-journal'

const SOURCE = resolve(__dirname, '../../../native/provider-exec/provider-exec.c')
const rmForce = (p: string) => rm(p, { recursive: true, force: true })
const sock = (s: unknown): Duplex => {
  if (!(s instanceof Duplex)) {
    throw new Error('sock')
  }
  return s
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
const within = (t0: number, lo: number, hi: number) => {
  const ms = performance.now() - t0
  expect(ms).toBeGreaterThanOrEqual(lo)
  expect(ms).toBeLessThan(hi)
}
async function withTimer<T>(ms: number, fn: () => void, body: () => Promise<T>): Promise<T> {
  const t = setTimeout(fn, ms)
  try {
    return await body()
  } finally {
    clearTimeout(t)
  }
}

describe('claude refresh-lock detection and path resolver', () => {
  it('honors agentId, entrypoint, basenames, skips win32 lookups, and encodes v2 argv', () => {
    const cwd = '/tmp/work dir'
    const env = { HOME: '/tmp/home', CLAUDE_CONFIG_DIR: 'sub "cfg" café' }
    const exp = resolve(cwd, 'sub "cfg" café', '.oauth_refresh.lock')
    const marked = withOrcaClaudeChatEntrypoint(env, 'linux')
    const winLock = 'C:\\Users\\Ada\\.claude\\.oauth_refresh.lock'
    const winP = { userprofile: 'C:\\Users\\Ada' }
    const rows: [string, Record<string, string>, string | undefined, NodeJS.Platform, unknown][] = [
      ['node', env, 'claude', 'linux', exp],
      ['/usr/bin/claude', env, 'codex', 'linux', undefined],
      ['node', marked, undefined, 'linux', exp],
      ['/opt/bin/claude', env, undefined, 'linux', exp],
      ['C:\\bin\\claude.cmd', winP, undefined, 'win32', winLock],
      ['/usr/bin/claude-code', env, undefined, 'linux', undefined]
    ]
    for (const [cmd, e, id, p, want] of rows) {
      const dir = p === 'win32' ? 'C:\\repo' : cwd
      expect(refreshLockForLaunch(cmd, e, dir, id, p).claudeRefreshLock).toBe(want)
    }
    const homeLock = claudeRefreshLockPath({ HOME: '/tmp/u' }, cwd, 'linux')
    expect(homeLock).toBe('/tmp/u/.claude/.oauth_refresh.lock')
    const spec = (cmd: string, e: Record<string, string>, p: NodeJS.Platform) =>
      createProviderSpawnSpec({ command: cmd, args: ['--print'], cwd: '/tmp/work' }, e, p)
    const c = spec('/usr/bin/claude', { HOME: '/tmp/home' }, 'linux')
    const o = spec('/usr/bin/codex', { HOME: '/tmp/home' }, 'linux')
    expect(c.args[0]).toBe('--cli-input-fd7-refresh-v2')
    expect(c.args[5]).toBe('/tmp/home/.claude/.oauth_refresh.lock')
    expect(c.args[6]).toBe('--')
    expect([o.args[0], o.claudeRefreshLock]).toEqual(['--cli-input-fd7', undefined])
    for (const width of [100, 1000]) {
      const pairs = Array.from({ length: width }, (_, i) => [`K_${i}`, 'v'])
      const winEnv = { USERPROFILE: 'C:\\Users\\Ada', ...Object.fromEntries(pairs) }
      const mWin = withOrcaClaudeChatEntrypoint(winEnv, 'win32')
      const spy = vi.spyOn(Object, 'keys')
      let enumerated = 0
      let [s1, s2]: ReturnType<typeof spec>[] = []
      try {
        s1 = spec('node.exe', mWin, 'win32')
        s2 = spec('C:\\bin\\claude.cmd', winEnv, 'win32')
        const count = (r: { value?: unknown }) => (Array.isArray(r.value) ? r.value.length : 0)
        enumerated = spy.mock.results.reduce((n, r) => n + count(r), 0)
      } finally {
        spy.mockRestore()
      }
      expect(enumerated).toBe(0)
      expect(s1.args).toEqual(['--print'])
      expect(s2.args).toEqual(['--print'])
      expect(s1.claudeRefreshLock ?? s2.claudeRefreshLock).toBeUndefined()
    }
  })
})

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
  'native POSIX v2 refresh-lock watcher and session input relay',
  () => {
    let [buildDir, binary, staticBinary] = ['', '', '']
    const tempDirs: string[] = []
    const rawChildren: ChildProcess[] = []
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
    afterEach(async () => {
      rawChildren.splice(0).forEach((c) => c.kill('SIGKILL'))
      await Promise.all(tempDirs.splice(0).map(rmForce))
    })
    afterAll(() => rmForce(buildDir))
    const makeDir = (p: string) => {
      const dir = fs.mkdtempSync(join(tmpdir(), p))
      tempDirs.push(dir)
      return dir
    }
    function spawnV2(args: string[], cli: string, extraFd?: number) {
      const p5 = Array<'pipe'>(5).fill('pipe')
      const stdio: ('ignore' | 'pipe' | number)[] = ['ignore', 'pipe', 'ignore', ...p5]
      if (extraFd !== undefined) {
        stdio.push(extraFd)
      }
      const argv = ['--cli-input-fd7-refresh-v2', ...args, '--', process.execPath, '-e', cli]
      const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
      const child = spawn(binary, argv, { env, stdio })
      rawChildren.push(child)
      const [owner, gate, status, outcome, input] = child.stdio.slice(3, 8).map(sock)
      return { child, owner, gate, status, outcome, input }
    }
    async function readyV2(args: string[], cli: string) {
      const p = spawnV2(args, cli)
      await readLine(p.status)
      p.gate.write('g\n')
      expect(await readLine(p.child.stdout!)).toBe('READY')
      return { ...p, outP: readLine(p.outcome), ownP: readLine(p.owner) }
    }
    async function expectDone(p: { outP: Promise<string>; ownP: Promise<string> }, code: number) {
      expect(JSON.parse(await p.outP)).toEqual({ code, signal: null })
      expect(await p.ownP).toBe('group-absent')
    }
    function spawnManagedV2(
      dir: string,
      cli: string,
      opts: Partial<Parameters<typeof spawnManagedProviderProcess>[1]> & { site: string }
    ) {
      const baseEnv = { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLAUDE_CONFIG_DIR: dir }
      const inheritedEnv = withOrcaClaudeChatEntrypoint(baseEnv, process.platform)
      const policy = () => ({
        gracefulExitMs: PROVIDER_SUPERVISOR_MAX_STOP_MS,
        forcedExitMs: 1_000,
        signalSupervisorOnClose: false
      })
      const base = { allowHost: false, ownerExecutable: binary, inheritedEnv }
      const extra = opts.lifetime === 'one-shot' ? opts : { policy, ...opts }
      const cmd = { command: process.execPath, args: ['-e', cli], cwd: dir }
      const managed = spawnManagedProviderProcess(cmd, { ...base, ...extra })
      return { managed, line: () => readLine(managed.child.stdout) }
    }

    it('rejects bad v2 args, clears missing/stale/symlink locks, and drains slow 160 KiB input', async () => {
      const badArgs = ['--cli-input-fd7-refresh-v2', '100', '500', 'session', 'stdin-end']
      const bad = spawn(binary, [...badArgs, 'rel/.lock', '--', '/bin/true'])
      rawChildren.push(bad)
      expect(await new Promise<number | null>((done) => bad.once('exit', done))).toBe(64)
      const dir = makeDir('orca-refresh-clear-')
      const [lockPath, targetDir] = [join(dir, '.oauth_refresh.lock'), join(dir, 'real-dir')]
      fs.mkdirSync(targetDir)
      const cli =
        "process.stdout.write('READY\\n');process.stdin.resume();process.stdin.on('end',()=>{process.stdout.write('EOF_OK\\n');process.exit(23)});process.on('SIGTERM',()=>process.exit(42))"
      for (const m of ['missing', 'stale', 'symlink'] as const) {
        await rmForce(lockPath)
        if (m === 'stale') {
          fs.mkdirSync(lockPath)
          fs.utimesSync(lockPath, 1_000_000, 1_000_000)
        } else if (m === 'symlink') {
          fs.symlinkSync(targetDir, lockPath)
        }
        const ownerExecutable = m === 'missing' ? staticBinary || binary : binary
        const s = spawnManagedV2(dir, cli, { site: `refresh-clear-${m}`, ownerExecutable })
        expect(s.managed.child).toBeInstanceOf(DirectProviderChild)
        expect(s.managed.child.refreshProtected).toBe(true)
        expect(await s.line()).toBe('READY')
        const [eofP, t0] = [s.line(), performance.now()]
        expect((await s.managed.close()).root).toBe('exited')
        expect([s.managed.exitStatus?.code, await eofP]).toEqual([23, 'EOF_OK'])
        within(t0, 0, 600)
      }
      await rmForce(lockPath)
      const slowCli =
        "const h=require('node:crypto').createHash('sha256');let n=0;process.stdout.write('READY\\n');setTimeout(()=>{process.stdin.on('data',c=>{n+=c.length;h.update(c)});process.stdin.on('end',()=>{process.stdout.write(n+':'+h.digest('hex')+'\\n');process.exit(0)})},350)"
      const slow = await readyV2(['1000', '500', 'session', 'stdin-end', lockPath], slowCli)
      const wantHash = createHash('sha256')
      slow.input.once('finish', () => slow.owner.write('stdin-end\n'))
      for (let i = 0; i < 10; i++) {
        const chunk = Buffer.alloc(16_384, 65 + i)
        wantHash.update(chunk)
        slow.input.write(chunk)
      }
      slow.input.end()
      expect(await readLine(slow.child.stdout!)).toBe(`163840:${wantHash.digest('hex')}`)
      await expectDone(slow, 0)
    })

    it('holds session EOF/TERM for fresh locks (incl. TERM grace), keeps one-shot direct, cancels early exit', async () => {
      const dir = makeDir('orca-refresh-hold-')
      const lockPath = join(dir, '.oauth_refresh.lock')
      fs.mkdirSync(lockPath)
      const holdCli =
        "let b='';process.stdout.write('READY\\n');process.stdin.on('data',c=>b+=c);process.stdin.on('end',()=>{process.stdout.write('GOT:'+b+'\\n');process.exit(23)});process.on('SIGTERM',()=>process.exit(42))"
      const s = spawnManagedV2(dir, holdCli, { site: 'refresh-hold' })
      expect(await s.line()).toBe('READY')
      const gotP = s.line()
      s.managed.child.stdin.write('final-frame')
      await withTimer(
        250,
        () => void rmForce(lockPath),
        async () => {
          const t0 = performance.now()
          expect((await s.managed.close()).root).toBe('exited')
          expect(s.managed.exitStatus?.code).toBe(23)
          expect(s.managed.child.groupVerdict).toBe('exited')
          expect(await gotP).toBe('GOT:final-frame')
          within(t0, 220, 900)
        }
      )
      const tfCli =
        "setInterval(()=>{},10000);process.stdout.write('READY\\n');process.on('SIGTERM',()=>process.stdout.write('TERM_ACK\\n'));process.stdin.resume();process.stdin.on('end',()=>{process.stdout.write('EOF_LATE\\n');process.exit(23)})"
      const tf = await readyV2(['500', '1500', 'session', 'stdin-end', lockPath], tfCli)
      tf.owner.write('term\n')
      expect(await readLine(tf.child.stdout!)).toBe('TERM_ACK')
      fs.writeFileSync(lockPath, 'fresh-during-term')
      const tTerm = performance.now()
      await withTimer(
        250,
        () => void rmForce(lockPath),
        async () => {
          tf.input.end()
          expect(await readLine(tf.child.stdout!)).toBe('EOF_LATE')
          within(tTerm, 220, 900)
          await expectDone(tf, 23)
        }
      )
      fs.mkdirSync(lockPath)
      const oneCli =
        "let b='';process.stdin.on('data',c=>b+=c);process.stdin.on('end',()=>{process.stdout.write('ECHO:'+b+'\\n');process.exit(0)})"
      const o = spawnManagedV2(dir, oneCli, { site: 'refresh-oneshot', lifetime: 'one-shot' })
      await o.managed.child.ready
      const [echoP, t1] = [o.line(), performance.now()]
      o.managed.child.stdin.end('hello-oneshot')
      await o.managed.exitPromise
      expect([await echoP, o.managed.exitStatus?.code]).toEqual(['ECHO:hello-oneshot', 0])
      within(t1, 0, 600)
      const earlyCli = "process.stdout.write('READY\\n');setTimeout(()=>process.exit(23),80)"
      const earlyArgs = ['1000', '1000', 'session', 'stdin-end-and-sigterm', lockPath]
      const early = await readyV2(earlyArgs, earlyCli)
      const t2 = performance.now()
      early.owner.end()
      await expectDone(early, 23)
      within(t2, 0, 600)
    })

    // Runs two real 1,000 ms native monotonic refresh-lock deadlines back-to-back.
    it('enforces the single 1,000 ms cap across persistent locks, repeated stops, and two-stage grace', async () => {
      const dir = makeDir('orca-refresh-cap-')
      const lockPath = join(dir, '.oauth_refresh.lock')
      fs.writeFileSync(lockPath, 'active-save')
      const cli =
        "setInterval(()=>{},10000);process.stdout.write('READY\\n');process.stdin.resume();process.stdin.on('end',()=>process.stdout.write('EOF_AT\\n'));process.on('SIGTERM',()=>{process.stdout.write('TERM_AT\\n');process.exit(42)})"
      const r1 = await readyV2(['500', '1500', 'session', 'stdin-end-and-sigterm', lockPath], cli)
      const t1 = performance.now()
      r1.input.end()
      r1.owner.write('stdin-end\n')
      setTimeout(() => r1.owner.write('term\n'), 150)
      setTimeout(() => r1.owner.write('term-brief\n'), 300)
      let line = await readLine(r1.child.stdout!)
      if (line === 'EOF_AT') {
        line = await readLine(r1.child.stdout!)
      }
      expect(line).toBe('TERM_AT')
      within(t1, 900, 1500)
      await expectDone(r1, 42)
      await rmForce(lockPath)
      fs.mkdirSync(lockPath)
      const r2 = await readyV2(['200', '1500', 'session', 'stdin-end', lockPath], cli)
      const t2 = performance.now()
      r2.input.end()
      await withTimer(
        250,
        () => void rmForce(lockPath),
        async () => {
          expect(await readLine(r2.child.stdout!)).toBe('EOF_AT')
          within(t2, 220, 900)
          fs.mkdirSync(lockPath)
          expect(await readLine(r2.child.stdout!)).toBe('TERM_AT')
          within(t2, 1100, 1650)
          await expectDone(r2, 42)
        }
      )
    }, 20_000)

    it('reaps on watcher death, recovers dead-watcher v2 journals, and leaks no fds or EPIPE stops', async () => {
      const dir = makeDir('orca-refresh-fds-journal-')
      const lockPath = join(dir, '.oauth_refresh.lock')
      fs.writeFileSync(lockPath, 'active-save')
      const wdCli =
        "setInterval(()=>{},12000);process.stdin.resume();process.on('SIGTERM',()=>{});process.stdout.write('READY\\n')"
      const wdOpts = { site: 'refresh-watcher-death', stdinEndGraceMs: 100, sigtermGraceMs: 100 }
      const wd = spawnManagedV2(dir, wdCli, wdOpts)
      expect(await wd.line()).toBe('READY')
      if (!(wd.managed.child instanceof DirectProviderChild)) {
        throw new Error('direct')
      }
      const dc = wd.managed.child
      const tKill = performance.now()
      dc.kill('SIGTERM')
      dc.kill('SIGTERM')
      dc.requestNativeClose('term-brief')
      await withTimer(
        100,
        () => process.kill(dc.watcherPid!, 'SIGKILL'),
        async () => {
          await wd.managed.exitPromise
          within(tKill, 0, 2_600)
          expect(dc.groupVerdict).toBe('exited')
        }
      )
      await rmForce(lockPath)
      const [j1, j2] = [join(dir, 'j1'), join(dir, 'j2')]
      fs.mkdirSync(j1, { mode: 0o700 })
      fs.mkdirSync(j2, { mode: 0o700 })
      const bootId = '11111111-2222-3333-4444-555555555555'
      const leakedPath = join(dir, 'leaked.db')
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
      const writeRec = (d: string, name: string, body: object) => {
        const json = JSON.stringify({ ...body, statePath: resolve(d) })
        fs.writeFileSync(join(d, name), json, { mode: 0o600 })
      }
      const pubV2 = async (p: ReturnType<typeof spawnV2>) => {
        const ids: { leaderPid: number; watcherPid: number } = JSON.parse(await readLine(p.status))
        const { leaderPid, watcherPid } = ids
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
        writeRec(j1, 'live.json', { ...rec, ...m1.identity })
        await recoverProviderOwnership(j1, bootId)
        expect(fs.readdirSync(j1)).toHaveLength(1)
        expect(() => process.kill(m1.leaderPid, 0)).not.toThrow()
        const wTargets = isLinux ? new Set(targetsOf(m1.watcherPid)) : new Set<string>()
        if (isLinux) {
          const both = [...targetsOf(p.child.pid!), ...targetsOf(m1.watcherPid)]
          expect(both).not.toContain(leakedPath)
        }
        p.gate.write('g\n')
        const lTargets: string[] = JSON.parse(await readLine(p.child.stdout!))
        if (isLinux) {
          expect(lTargets).not.toContain(leakedPath)
          expect(lTargets.filter((t) => /^(?:pipe|socket):/.test(t) && wTargets.has(t))).toEqual([])
        }
        const [outP, ownP] = [readLine(p.outcome), readLine(p.owner)]
        p.input.write('after-close')
        expect(await readLine(p.child.stdout!)).toBe('STILL_ALIVE')
        expect(JSON.parse(await outP)).toEqual({ code: 0, signal: null })
        p.owner.write('leader-exit\n')
        expect(await ownP).toBe('group-absent')
        const orpCli = "setInterval(()=>{},10000);process.stdout.write('ORPHAN\\n')"
        const orp = spawnV2(['50', '500', 'session', 'stdin-end', lockPath], orpCli)
        const m2 = await pubV2(orp)
        orp.gate.write('g\n')
        expect(await readLine(orp.child.stdout!)).toBe('ORPHAN')
        process.kill(m2.watcherPid, 'SIGKILL')
        await new Promise((done) => orp.owner.once('close', done))
        writeRec(j2, 'dead-w.json', { ...rec, ...m2.identity })
        await recoverProviderOwnership(j2, bootId)
        expect(fs.readdirSync(j2)).toHaveLength(0)
        expect(() => process.kill(-m2.leaderPid, 0)).toThrow()
      } finally {
        fs.closeSync(leakedFd)
      }
    })
  }
)

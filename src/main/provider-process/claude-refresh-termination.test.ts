import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import * as fs from 'node:fs'
import { rm } from 'node:fs/promises'
import { hostname, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { Duplex, type Readable } from 'node:stream'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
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
const sock = (stream: unknown): Duplex => {
  if (!(stream instanceof Duplex)) {
    throw new Error('provider exec fd is not a socket')
  }
  return stream
}
const readLine = (stream: Readable): Promise<string> =>
  new Promise((done, fail) => {
    let text = ''
    const onData = (chunk: Buffer): void => {
      text += chunk.toString()
      if (text.includes('\n')) {
        stream.off('data', onData)
        done(text.slice(0, text.indexOf('\n')))
      }
    }
    stream.on('data', onData).once('error', fail)
  })

describe('claude refresh-lock detection and path resolver', () => {
  it('honors agentId, entrypoint, exact basenames, and encodes v2 argv for Claude only', () => {
    const cwd = '/tmp/work dir'
    const env = { HOME: '/tmp/home', CLAUDE_CONFIG_DIR: 'sub "cfg" café' }
    const expected = resolve(cwd, 'sub "cfg" café', '.oauth_refresh.lock')
    const marked = withOrcaClaudeChatEntrypoint(env, 'linux')
    expect(refreshLockForLaunch('node', env, cwd, 'claude', 'linux').claudeRefreshLock).toBe(
      expected
    )
    expect(refreshLockForLaunch('/usr/bin/claude', env, cwd, 'codex', 'linux')).toEqual({})
    expect(refreshLockForLaunch('node', marked, cwd, undefined, 'linux').claudeRefreshLock).toBe(
      expected
    )
    expect(
      refreshLockForLaunch('/opt/bin/claude', env, cwd, undefined, 'linux').claudeRefreshLock
    ).toBe(expected)
    expect(
      refreshLockForLaunch(
        'C:\\bin\\claude.cmd',
        { userprofile: 'C:\\Users\\Ada' },
        'C:\\repo',
        undefined,
        'win32'
      ).claudeRefreshLock
    ).toBe('C:\\Users\\Ada\\.claude\\.oauth_refresh.lock')
    expect(refreshLockForLaunch('/usr/bin/claude-code', env, cwd, undefined, 'linux')).toEqual({})
    expect(claudeRefreshLockPath({ HOME: '/tmp/u' }, cwd, 'linux')).toBe(
      '/tmp/u/.claude/.oauth_refresh.lock'
    )

    const cSpec = createProviderSpawnSpec(
      { command: '/usr/bin/claude', args: ['--print'], cwd: '/tmp/work' },
      { HOME: '/tmp/home' },
      'linux'
    )
    expect(cSpec.args[0]).toBe('--cli-input-fd7-refresh-v2')
    expect(cSpec.args[5]).toBe('/tmp/home/.claude/.oauth_refresh.lock')
    expect(cSpec.args[6]).toBe('--')
    const oSpec = createProviderSpawnSpec(
      { command: '/usr/bin/codex', args: ['--print'], cwd: '/tmp/work' },
      { HOME: '/tmp/home' },
      'linux'
    )
    expect(oSpec.args[0]).toBe('--cli-input-fd7')
    expect(oSpec.claudeRefreshLock).toBeUndefined()
  })
})

describe.skipIf(process.platform !== 'darwin' && process.platform !== 'linux')(
  'native POSIX v2 refresh-lock watcher and session input relay',
  () => {
    let buildDir = ''
    let binary = ''
    let staticBinary = ''
    const tempDirs: string[] = []
    const rawChildren: ChildProcess[] = []

    beforeAll(() => {
      buildDir = fs.mkdtempSync(join(tmpdir(), 'orca-provider-exec-v2-'))
      binary = join(buildDir, 'orca-provider-exec')
      const base = ['-std=c11', '-O2', '-Wall', '-Wextra', '-Werror', '-pthread']
      execFileSync(process.platform === 'darwin' ? 'clang' : 'cc', [...base, SOURCE, '-o', binary])
      if (process.platform === 'linux') {
        staticBinary = join(buildDir, 'orca-provider-exec-static')
        const flags = [
          '-static',
          SOURCE,
          '-Wl,--whole-archive',
          '-lpthread',
          '-Wl,--no-whole-archive'
        ]
        execFileSync('cc', [...base, ...flags, '-o', staticBinary])
      }
    })
    afterEach(async () => {
      while (rawChildren.length > 0) {
        rawChildren.pop()?.kill('SIGKILL')
      }
      while (tempDirs.length > 0) {
        await rm(tempDirs.pop()!, { recursive: true, force: true })
      }
    })
    afterAll(() => rm(buildDir, { recursive: true, force: true }))

    const makeDir = (prefix: string): string => {
      const dir = fs.mkdtempSync(join(tmpdir(), prefix))
      tempDirs.push(dir)
      return dir
    }

    function spawnV2(
      args: [string, string, string, string, string],
      cli: string,
      extraFd?: number
    ) {
      const stdio: ('ignore' | 'pipe' | number)[] = [
        'ignore',
        'pipe',
        'ignore',
        'pipe',
        'pipe',
        'pipe',
        'pipe',
        'pipe',
        ...(extraFd === undefined ? [] : [extraFd])
      ]
      const child = spawn(
        binary,
        ['--cli-input-fd7-refresh-v2', ...args, '--', process.execPath, '-e', cli],
        { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio }
      )
      rawChildren.push(child)
      const [owner, gate, status, outcome, input] = child.stdio.slice(3, 8).map(sock)
      return { child, owner, gate, status, outcome, input }
    }

    function spawnManagedV2(
      dir: string,
      cli: string,
      opts: { execPath?: string; lifetime?: 'session' | 'one-shot'; site: string }
    ) {
      const env = withOrcaClaudeChatEntrypoint(
        { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLAUDE_CONFIG_DIR: dir },
        process.platform
      )
      const policy = () => ({
        gracefulExitMs: PROVIDER_SUPERVISOR_MAX_STOP_MS,
        forcedExitMs: 1_000,
        signalSupervisorOnClose: false
      })
      const managed = spawnManagedProviderProcess(
        { command: process.execPath, args: ['-e', cli], cwd: dir },
        {
          site: opts.site,
          allowHost: false,
          lifetime: opts.lifetime,
          ownerExecutable: opts.execPath ?? binary,
          inheritedEnv: env,
          ...(opts.lifetime === 'one-shot' ? {} : { policy })
        }
      )
      let out = ''
      managed.child.stdout.on('data', (c) => void (out += String(c)))
      const waitForOut = (needle: string): Promise<void> =>
        new Promise((done) => {
          const check = (): void => {
            if (out.includes(needle)) {
              managed.child.stdout.off('data', check)
              done()
            }
          }
          managed.child.stdout.on('data', check)
          check()
        })
      return { managed, output: () => out, waitForOut }
    }

    it('rejects malformed v2 invocations and proceeds immediately on missing, stale, or symlink locks', async () => {
      const bad = spawn(binary, [
        '--cli-input-fd7-refresh-v2',
        '100',
        '500',
        'session',
        'stdin-end',
        'rel/.lock',
        '--',
        '/bin/true'
      ])
      rawChildren.push(bad)
      expect(await new Promise<number | null>((done) => bad.once('exit', done))).toBe(64)

      const dir = makeDir('orca-refresh-clear-')
      const lockPath = join(dir, '.oauth_refresh.lock')
      const targetDir = join(dir, 'real-dir')
      fs.mkdirSync(targetDir)
      const cases = [
        { label: 'missing', setup: () => {}, execPath: staticBinary || binary },
        {
          label: 'stale',
          setup: () => {
            fs.mkdirSync(lockPath)
            // Fixed past epoch well beyond the 60 s staleness threshold without using wall clock.
            fs.utimesSync(lockPath, 1_000_000, 1_000_000)
          },
          execPath: binary
        },
        { label: 'symlink', setup: () => fs.symlinkSync(targetDir, lockPath), execPath: binary }
      ]
      const cli =
        "process.stdout.write('READY\\n');process.stdin.resume();process.stdin.on('end',()=>{process.stdout.write('EOF_OK\\n');process.exit(23)});process.on('SIGTERM',()=>process.exit(42))"
      for (const c of cases) {
        await rm(lockPath, { recursive: true, force: true })
        c.setup()
        const { managed, output, waitForOut } = spawnManagedV2(dir, cli, {
          site: `refresh-clear-${c.label}`,
          execPath: c.execPath
        })
        expect(managed.child).toBeInstanceOf(DirectProviderChild)
        expect(managed.child.refreshProtected).toBe(true)
        await waitForOut('READY\n')
        const start = performance.now()
        expect((await managed.close()).root).toBe('exited')
        expect(managed.exitStatus?.code).toBe(23)
        expect(output()).toContain('EOF_OK\n')
        expect(performance.now() - start).toBeLessThan(600)
      }
    })

    it('holds session EOF/TERM for a fresh lock (250 ms), keeps one-shot direct, and cancels on early exit', async () => {
      const dir = makeDir('orca-refresh-hold-')
      const lockPath = join(dir, '.oauth_refresh.lock')
      fs.mkdirSync(lockPath)
      const sessionCli =
        "let b='';process.stdout.write('READY\\n');process.stdin.on('data',c=>b+=c);process.stdin.on('end',()=>{process.stdout.write('GOT:'+b+'\\n');process.exit(23)});process.on('SIGTERM',()=>process.exit(42))"
      const s = spawnManagedV2(dir, sessionCli, { site: 'refresh-hold' })
      await s.waitForOut('READY\n')
      s.managed.child.stdin.write('final-frame')
      const timer = setTimeout(() => void rm(lockPath, { recursive: true, force: true }), 250)
      try {
        const t0 = performance.now()
        expect((await s.managed.close()).root).toBe('exited')
        const ms = performance.now() - t0
        expect(s.managed.exitStatus?.code).toBe(23)
        expect(s.managed.child.groupVerdict).toBe('exited')
        expect(s.output()).toContain('GOT:final-frame\n')
        expect(ms).toBeGreaterThanOrEqual(220)
        expect(ms).toBeLessThan(900)
      } finally {
        clearTimeout(timer)
      }

      fs.mkdirSync(lockPath)
      const oneShotCli =
        "let b='';process.stdin.on('data',c=>b+=c);process.stdin.on('end',()=>{process.stdout.write('ECHO:'+b+'\\n');process.exit(0)})"
      const o = spawnManagedV2(dir, oneShotCli, { site: 'refresh-oneshot', lifetime: 'one-shot' })
      await o.managed.child.ready
      const t1 = performance.now()
      o.managed.child.stdin.end('hello-oneshot')
      await o.managed.exitPromise
      expect(o.output()).toBe('ECHO:hello-oneshot\n')
      expect(o.managed.exitStatus?.code).toBe(0)
      expect(performance.now() - t1).toBeLessThan(600)

      const early = spawnV2(
        ['1000', '1000', 'session', 'stdin-end-and-sigterm', lockPath],
        "process.stdout.write('READY\\n');setTimeout(()=>process.exit(23),80)"
      )
      await readLine(early.status)
      early.gate.write('g\n')
      expect(await readLine(early.child.stdout!)).toBe('READY')
      const t2 = performance.now()
      early.owner.end()
      expect(JSON.parse(await readLine(early.outcome))).toEqual({ code: 23, signal: null })
      expect(await readLine(early.owner)).toBe('group-absent')
      expect(performance.now() - t2).toBeLessThan(600)
    })

    // Runs two real 1,000 ms native monotonic refresh-lock deadlines back-to-back.
    it('enforces the single 1,000 ms cap across persistent locks, repeated stops, and two-stage grace', async () => {
      const dir = makeDir('orca-refresh-cap-')
      const lockPath = join(dir, '.oauth_refresh.lock')
      fs.writeFileSync(lockPath, 'active-save')
      const cli =
        "setInterval(()=>{},10000);process.stdout.write('READY\\n');process.stdin.resume();process.stdin.on('end',()=>process.stdout.write('EOF_AT\\n'));process.on('SIGTERM',()=>{process.stdout.write('TERM_AT\\n');process.exit(42)})"

      const run1 = spawnV2(['500', '1500', 'session', 'stdin-end-and-sigterm', lockPath], cli)
      await readLine(run1.status)
      run1.gate.write('g\n')
      expect(await readLine(run1.child.stdout!)).toBe('READY')
      const [out1, own1, t1] = [readLine(run1.outcome), readLine(run1.owner), performance.now()]
      run1.input.end()
      run1.owner.write('stdin-end\n')
      setTimeout(() => run1.owner.write('term\n'), 150)
      setTimeout(() => run1.owner.write('term-brief\n'), 300)
      let line = await readLine(run1.child.stdout!)
      if (line === 'EOF_AT') {
        line = await readLine(run1.child.stdout!)
      }
      expect(line).toBe('TERM_AT')
      expect(performance.now() - t1).toBeGreaterThanOrEqual(900)
      expect(performance.now() - t1).toBeLessThan(1500)
      expect(JSON.parse(await out1)).toEqual({ code: 42, signal: null })
      expect(await own1).toBe('group-absent')

      await rm(lockPath, { recursive: true, force: true })
      fs.mkdirSync(lockPath)
      const run2 = spawnV2(['200', '1500', 'session', 'stdin-end', lockPath], cli)
      await readLine(run2.status)
      run2.gate.write('g\n')
      expect(await readLine(run2.child.stdout!)).toBe('READY')
      const [out2, own2, t2] = [readLine(run2.outcome), readLine(run2.owner), performance.now()]
      run2.input.end()
      const timer = setTimeout(() => void rm(lockPath, { recursive: true, force: true }), 250)
      try {
        expect(await readLine(run2.child.stdout!)).toBe('EOF_AT')
        expect(performance.now() - t2).toBeGreaterThanOrEqual(220)
        fs.mkdirSync(lockPath)
        expect(await readLine(run2.child.stdout!)).toBe('TERM_AT')
        const elapsed2 = performance.now() - t2
        expect(elapsed2).toBeGreaterThanOrEqual(1100)
        expect(elapsed2).toBeLessThan(1650)
        expect(JSON.parse(await out2)).toEqual({ code: 42, signal: null })
        expect(await own2).toBe('group-absent')
      } finally {
        clearTimeout(timer)
      }
    }, 20_000)

    it('writes v2 journal records with absence-only restart recovery and leaks no fds or EPIPE stops', async () => {
      const dir = makeDir('orca-refresh-fds-journal-')
      const journalDir = join(dir, 'journal')
      fs.mkdirSync(journalDir, { mode: 0o700 })
      const bootId = '11111111-2222-3333-4444-555555555555'
      const leakedPath = join(dir, 'leaked.db')
      fs.writeFileSync(leakedPath, 'secret')
      const leakedFd = fs.openSync(leakedPath, 'r')
      const targetsOf = (pid: number): string[] =>
        fs.readdirSync(`/proc/${pid}/fd`).flatMap((f) => {
          try {
            return [fs.readlinkSync(`/proc/${pid}/fd/${f}`)]
          } catch {
            return []
          }
        })
      try {
        const isLinux = process.platform === 'linux'
        const dump = isLinux
          ? "JSON.stringify(require('node:fs').readdirSync('/proc/self/fd').flatMap(f=>{try{return[require('node:fs').readlinkSync('/proc/self/fd/'+f)]}catch{return[]}}))"
          : "'[]'"
        const cli = `console.log(${dump});process.stdin.destroy();setTimeout(()=>{console.log('STILL_ALIVE');process.exit(0)},180)`
        const { child, owner, gate, status, outcome, input } = spawnV2(
          ['50', '500', 'session', 'stdin-end', join(dir, '.oauth_refresh.lock')],
          cli,
          leakedFd
        )
        input.on('error', () => {})
        const { leaderPid, watcherPid }: { leaderPid: number; watcherPid: number } = JSON.parse(
          await readLine(status)
        )
        const pub = await publishProviderOwnership('', null, leaderPid, watcherPid, child.pid!, 2)
        expect(pub.identity.pgid).toBe(leaderPid)
        const deadOwner = {
          pid: 2,
          ppid: 1,
          pgid: 2,
          startedAt: '0',
          startResolution: pub.identity.leader.startResolution
        }
        fs.writeFileSync(
          join(journalDir, 'dead.json'),
          JSON.stringify({
            version: 2,
            nonce: '22222222-2222-4222-8222-222222222222',
            hostname: hostname(),
            statePath: resolve(journalDir),
            bootId,
            owner: deadOwner,
            ...pub.identity
          }),
          { mode: 0o600 }
        )
        await recoverProviderOwnership(journalDir, bootId)
        expect(fs.readdirSync(journalDir).filter((f) => f.endsWith('.json'))).toHaveLength(1)
        expect(() => process.kill(leaderPid, 0)).not.toThrow()

        const watcherTargets = isLinux ? new Set(targetsOf(watcherPid)) : new Set<string>()
        if (isLinux) {
          expect(targetsOf(child.pid!)).not.toContain(leakedPath)
          expect(targetsOf(watcherPid)).not.toContain(leakedPath)
        }
        gate.write('g\n')
        const leaderTargets: string[] = JSON.parse(await readLine(child.stdout!))
        if (isLinux) {
          expect(leaderTargets).not.toContain(leakedPath)
          const shared = leaderTargets.filter(
            (t) => (t.startsWith('pipe:') || t.startsWith('socket:')) && watcherTargets.has(t)
          )
          expect(shared).toEqual([])
        }
        const [outcomeLine, ownerLine] = [readLine(outcome), readLine(owner)]
        input.write('after-close')
        expect(await readLine(child.stdout!)).toBe('STILL_ALIVE')
        expect(JSON.parse(await outcomeLine)).toEqual({ code: 0, signal: null })
        owner.write('leader-exit\n')
        expect(await ownerLine).toBe('group-absent')
      } finally {
        fs.closeSync(leakedFd)
      }
    })
  }
)

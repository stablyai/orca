import { EventEmitter } from 'node:events'
import {
  chmodSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCAD_LOCAL_SERVE_SELECTION_ENTRY } from '../../../../shared/remote-runtime/serve-supervisor/orcad-local-serve-selection'
import {
  ORCAD_TARBALL_CURRENT_LINK,
  ORCAD_TARBALL_LAUNCHER_REL,
  ORCAD_TARBALL_RELEASES_DIR,
  detectOrcadTarballInstall,
  resolveOrcadCurrentReleasePath,
  switchOrcadCurrentRelease
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-tarball-layout'
import {
  readOrcadUpdateState,
  writeOrcadUpdateState
} from '../../../../shared/remote-runtime/orcad-distribution/orcad-tarball-update-state'
import {
  waitForOrcadChildWithHealthCheck,
  type HealthWatchedChild
} from './serve-orcad-health-watch'
import { superviseServeService } from '../supervision/serve-supervised-service'
import { createSupervisedOrcadTarballUpdate } from './serve-orcad-tarball-update'

const TEST_TIMESTAMP_MS = 1_700_000_000_000
const tempDirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeVersionedInstall(root: string, versions: string[], active: string): void {
  mkdirSync(join(root, 'bin'), { recursive: true })
  writeFileSync(
    join(root, ...ORCAD_TARBALL_LAUNCHER_REL.split('/')),
    '#!/bin/sh\nroot=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd -P)\nexec "$root/current/bin/orca-ide" "$@"\n',
    { mode: 0o755 }
  )
  for (const version of versions) {
    const dir = join(root, ORCAD_TARBALL_RELEASES_DIR, version)
    mkdirSync(join(dir, 'bin'), { recursive: true })
    mkdirSync(join(dir, 'orcad', 'out', 'cli'), { recursive: true })
    mkdirSync(join(dir, 'out', 'main'), { recursive: true })
    mkdirSync(join(dir, 'runtimes', 'node-test', 'bin'), { recursive: true })
    const launcher = join(dir, ...ORCAD_TARBALL_LAUNCHER_REL.split('/'))
    writeFileSync(launcher, `#!/bin/sh\necho "orca ${version}"\n`, { mode: 0o755 })
    chmodSync(launcher, 0o755)
    writeFileSync(join(dir, 'orcad', 'orcad-server.js'), '// server\n')
    writeFileSync(join(dir, 'orcad', 'out', 'cli', 'index.js'), '// cli\n')
    const selectionEntry = join(dir, 'out', 'main', `${ORCAD_LOCAL_SERVE_SELECTION_ENTRY}.js`)
    mkdirSync(dirname(selectionEntry), { recursive: true })
    writeFileSync(selectionEntry, '// select\n')
    writeFileSync(
      join(dir, 'VERSION'),
      `orca ${version}\norcad 0.1.0+deadbeef1234\nnode 24.22.3\ntarget linux-x64-glibc\n`
    )
  }
  symlinkSync(`${ORCAD_TARBALL_RELEASES_DIR}/${active}`, join(root, ORCAD_TARBALL_CURRENT_LINK))
}

class FakeHealthChild extends EventEmitter implements HealthWatchedChild {
  readonly pid = 424242
  readonly killedSignals: (string | number | undefined)[] = []

  kill(signal?: NodeJS.Signals | number): boolean {
    this.killedSignals.push(signal)
    return true
  }
}

describe('serve-orcad-tarball-update', () => {
  it('re-execs through the stable launcher when current points to a newer release', async () => {
    const root = await makeTempDir('orca-sup-reexec-')
    writeVersionedInstall(root, ['1.4.214', '1.4.285'], '1.4.214')
    const install = (await detectOrcadTarballInstall(
      join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.214')
    ))!
    const execCalls: { file: string; args: string[]; env: NodeJS.ProcessEnv }[] = []
    const updater = createSupervisedOrcadTarballUpdate({
      install,
      argv: ['/node', '/cli/index.js', 'serve', '--supervise', '--port', '6768'],
      env: {
        PATH: '/usr/bin',
        ELECTRON_RUN_AS_NODE: '1',
        ORCA_USER_DATA_PATH: '/tmp/profile'
      },
      execve: (file, args, env) => execCalls.push({ file, args, env }),
      log: () => undefined,
      probe: async () => null
    })

    expect(await updater.isCurrentSuperseded()).toBe(false)
    await switchOrcadCurrentRelease(root, 'releases/1.4.285')
    expect(await updater.isCurrentSuperseded()).toBe(true)

    await updater.reexecIfSuperseded(() => false)
    expect(execCalls).toHaveLength(1)
    expect(execCalls[0].file).toBe(join(realpathSync(root), 'bin', 'orca-ide'))
    expect(execCalls[0].args).toEqual([
      join(realpathSync(root), 'bin', 'orca-ide'),
      'serve',
      '--supervise',
      '--port',
      '6768'
    ])
    expect(execCalls[0].env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(execCalls[0].env.ORCA_USER_DATA_PATH).toBe('/tmp/profile')
  })

  it('rolls back immediately if the new release fails its pre-exec version probe', async () => {
    const root = await makeTempDir('orca-sup-probe-fail-')
    writeVersionedInstall(root, ['1.4.214', '1.4.285'], '1.4.285')
    await writeOrcadUpdateState(root, {
      schemaVersion: 1,
      phase: 'pending-health',
      fromVersion: '1.4.214',
      targetVersion: '1.4.285',
      previousRelease: 'releases/1.4.214',
      targetRelease: 'releases/1.4.285',
      attempts: 0,
      requestedAtMs: TEST_TIMESTAMP_MS
    })
    const install = (await detectOrcadTarballInstall(
      join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.214')
    ))!
    const execve = vi.fn()
    const updater = createSupervisedOrcadTarballUpdate({
      install,
      argv: ['/node', '/cli/index.js', 'serve', '--supervise'],
      env: {},
      execve,
      log: () => undefined,
      probe: async () => 'GLIBC_2.99 not found'
    })

    const reason = await updater.reexecIfSuperseded(() => false)
    expect(reason).toContain('GLIBC_2.99 not found')
    expect(execve).not.toHaveBeenCalled()
    expect(await resolveOrcadCurrentReleasePath(root)).toBe(
      realpathSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.214'))
    )
    expect((await readOrcadUpdateState(root))?.phase).toBe('rolled-back')
  })

  it('does not roll back when a second profile boots during a live pending-health attempt, and rolls back once that PID exits without confirming', async () => {
    const root = await makeTempDir('orca-sup-multi-pending-')
    writeVersionedInstall(root, ['1.4.214', '1.4.285'], '1.4.285')
    await writeOrcadUpdateState(root, {
      schemaVersion: 1,
      phase: 'pending-health',
      fromVersion: '1.4.214',
      targetVersion: '1.4.285',
      previousRelease: 'releases/1.4.214',
      targetRelease: 'releases/1.4.285',
      attempts: 0,
      requestedAtMs: TEST_TIMESTAMP_MS
    })
    const install = (await detectOrcadTarballInstall(
      join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.285')
    ))!
    const alivePids = new Set<number>([71001, 71002])
    const checkAlive = (pid: number): boolean => alivePids.has(pid)
    const execveA = vi.fn()
    const execveB = vi.fn()
    const profileA = createSupervisedOrcadTarballUpdate({
      install,
      argv: ['/node', '/cli/index.js', 'serve', '--supervise'],
      env: {},
      execve: execveA,
      log: () => undefined,
      probe: async () => null,
      pid: 71001,
      checkAlive
    })
    const profileB = createSupervisedOrcadTarballUpdate({
      install,
      argv: ['/node', '/cli/index.js', 'serve', '--supervise'],
      env: {},
      execve: execveB,
      log: () => undefined,
      probe: async () => null,
      pid: 71002,
      checkAlive
    })

    const first = await profileA.preparePendingHealthAttempt(() => false)
    expect(first).toMatchObject({ attempts: 1, attemptPid: 71001 })

    // While Profile A (71001) is alive booting 1.4.285, Profile B (71002) must NOT trigger rollback.
    const second = await profileB.preparePendingHealthAttempt(() => false)
    expect(second).toBeNull()
    expect(execveB).not.toHaveBeenCalled()
    expect(await resolveOrcadCurrentReleasePath(root)).toBe(
      realpathSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.285'))
    )
    expect(await readOrcadUpdateState(root)).toMatchObject({
      phase: 'pending-health',
      attempts: 1,
      attemptPid: 71001
    })

    // Once Profile A dies without confirming health, the next start rolls back and re-execs 1.4.214.
    alivePids.delete(71001)
    const afterCrash = await profileB.preparePendingHealthAttempt(() => false)
    expect(afterCrash).toBeNull()
    expect(await resolveOrcadCurrentReleasePath(root)).toBe(
      realpathSync(join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.214'))
    )
    expect((await readOrcadUpdateState(root))?.phase).toBe('rolled-back')
    expect(execveB).toHaveBeenCalledTimes(1)
  })

  it('triggers rollback when child exits before ready or times out, and skips rollback once ready', async () => {
    const failChild = new FakeHealthChild()
    const onFail = vi.fn()
    const failPromise = waitForOrcadChildWithHealthCheck(failChild, {
      targetVersion: '1.4.285',
      timeoutMs: 5_000,
      onHealthFailure: onFail
    })
    failChild.emit('exit', 1, null)
    expect(await failPromise).toBe(1)
    expect(onFail).toHaveBeenCalledTimes(1)
    expect(onFail.mock.calls[0][0]).toContain('exited with code 1')

    vi.useFakeTimers()
    const timeoutChild = new FakeHealthChild()
    const onTimeout = vi.fn()
    const timeoutPromise = waitForOrcadChildWithHealthCheck(timeoutChild, {
      targetVersion: '1.4.285',
      timeoutMs: 30,
      onHealthFailure: onTimeout
    })
    await vi.advanceTimersByTimeAsync(60)
    expect(timeoutChild.killedSignals).toContain('SIGTERM')
    timeoutChild.emit('exit', null, 'SIGTERM')
    expect(await timeoutPromise).toBe(1)
    expect(onTimeout).toHaveBeenCalledTimes(1)
    expect(onTimeout.mock.calls[0][0]).toContain('did not report healthy')
    vi.useRealTimers()

    const okChild = new FakeHealthChild()
    const onOkFail = vi.fn()
    const okPromise = waitForOrcadChildWithHealthCheck(okChild, {
      targetVersion: '1.4.285',
      timeoutMs: 5_000,
      onHealthFailure: onOkFail
    })
    okChild.emit('message', { type: 'orca:serve-ready', version: '1.4.285', runtimeId: 'rt_new' })
    okChild.emit('exit', 0, null)
    expect(await okPromise).toBe(0)
    expect(onOkFail).not.toHaveBeenCalled()
  })

  it('superviseServeService re-execs immediately without crash-brake strikes when current switches', async () => {
    const root = await makeTempDir('orca-sup-loop-')
    writeVersionedInstall(root, ['1.4.214', '1.4.285'], '1.4.214')
    const install = (await detectOrcadTarballInstall(
      join(root, ORCAD_TARBALL_RELEASES_DIR, '1.4.214')
    ))!
    const writeBrake = vi.fn()
    let stopListener: (() => void) | null = null
    const execCalls: string[] = []
    const tarballUpdate = createSupervisedOrcadTarballUpdate({
      install,
      argv: ['/node', '/cli/index.js', 'serve', '--supervise'],
      env: {},
      execve: (file) => {
        execCalls.push(file)
        stopListener?.()
      },
      log: () => undefined,
      probe: async () => null
    })

    const code = await superviseServeService({
      userDataPath: join(root, 'profile'),
      executable: join(root, 'bin', 'orca-ide'),
      appRoot: install.releaseRoot,
      force: false,
      tarballUpdate,
      readInstallEvidence: async () => ({ kind: 'clear' }),
      buildIdentity: () => '1.4.214',
      readBrake: () => null,
      writeBrake,
      onStopSignal: (listener) => {
        stopListener = listener
        return () => {
          stopListener = null
        }
      },
      log: () => undefined,
      runOnce: async () => {
        await switchOrcadCurrentRelease(root, 'releases/1.4.285')
        return 0
      }
    })

    expect(code).toBe(0)
    expect(execCalls).toEqual([join(realpathSync(root), 'bin', 'orca-ide')])
    expect(writeBrake).not.toHaveBeenCalled()
  })

  it('does not roll back on restart after graceful SIGTERM, ignores stale current on manual flat replacement, and recovers from interrupted migration or failed execve', async () => {
    const stopRoot = await makeTempDir('orca-graceful-stop-')
    writeVersionedInstall(stopRoot, ['1.4.214', '1.4.285'], '1.4.285')
    await writeOrcadUpdateState(stopRoot, {
      schemaVersion: 1,
      phase: 'pending-health',
      fromVersion: '1.4.214',
      targetVersion: '1.4.285',
      previousRelease: 'releases/1.4.214',
      targetRelease: 'releases/1.4.285',
      attempts: 0,
      requestedAtMs: TEST_TIMESTAMP_MS
    })
    const stopInstall = (await detectOrcadTarballInstall(
      join(stopRoot, ORCAD_TARBALL_RELEASES_DIR, '1.4.285')
    ))!
    const stopUpdater = createSupervisedOrcadTarballUpdate({
      install: stopInstall,
      argv: ['/node', '/cli/index.js', 'serve', '--supervise'],
      env: {},
      execve: vi.fn(),
      log: () => undefined,
      probe: async () => null
    })
    const firstAttempt = await stopUpdater.preparePendingHealthAttempt(() => false)
    expect(firstAttempt?.attempts).toBe(1)

    const stoppingChild = new FakeHealthChild()
    const onStopFail = vi.fn()
    vi.useFakeTimers()
    const stopPromise = waitForOrcadChildWithHealthCheck(stoppingChild, {
      targetVersion: '1.4.285',
      timeoutMs: 30,
      onHealthFailure: onStopFail,
      onInterrupted: () => stopUpdater.releasePendingHealthAttempt(firstAttempt!)
    })
    process.emit('SIGTERM', 'SIGTERM')
    expect(stoppingChild.killedSignals).toContain('SIGTERM')
    // Graceful shutdown crossing the readiness deadline must still cancel the attempt rather than roll back.
    await vi.advanceTimersByTimeAsync(100)
    stoppingChild.emit('exit', 0, null)
    vi.useRealTimers()
    expect(await stopPromise).toBe(0)
    expect(onStopFail).not.toHaveBeenCalled()
    expect(await readOrcadUpdateState(stopRoot)).toMatchObject({
      phase: 'pending-health',
      attempts: 0
    })
    const nextSupervisor = createSupervisedOrcadTarballUpdate({
      install: stopInstall,
      argv: ['/node', '/cli/index.js', 'serve', '--supervise'],
      env: {},
      execve: vi.fn(),
      log: () => undefined,
      probe: async () => null
    })
    const retryAttempt = await nextSupervisor.preparePendingHealthAttempt(() => false)
    expect(retryAttempt?.attempts).toBe(1)
    expect(await resolveOrcadCurrentReleasePath(stopRoot)).toBe(
      realpathSync(join(stopRoot, ORCAD_TARBALL_RELEASES_DIR, '1.4.285'))
    )

    // Manual flat extraction over a previously versioned install must not switch back to stale `current`.
    const manualRoot = await makeTempDir('orca-manual-flat-')
    writeVersionedInstall(manualRoot, ['1.4.214', '1.4.285'], '1.4.285')
    mkdirSync(join(manualRoot, 'orcad', 'out', 'cli'), { recursive: true })
    mkdirSync(join(manualRoot, 'runtimes', 'node-test', 'bin'), { recursive: true })
    const manualSel = join(manualRoot, 'out', 'main', `${ORCAD_LOCAL_SERVE_SELECTION_ENTRY}.js`)
    mkdirSync(dirname(manualSel), { recursive: true })
    writeFileSync(manualSel, '// select\n')
    writeFileSync(join(manualRoot, 'orcad', 'orcad-server.js'), '// server\n')
    writeFileSync(join(manualRoot, 'orcad', 'out', 'cli', 'index.js'), '// cli\n')
    writeFileSync(
      join(manualRoot, 'VERSION'),
      'orca 1.4.300\norcad 0.1.0+deadbeef1234\nnode 24.22.3\ntarget linux-x64-glibc\n'
    )
    writeFileSync(join(manualRoot, 'bin', 'orca-ide'), '#!/bin/sh\necho flat-1.4.300\n', {
      mode: 0o755
    })
    const manualInstall = (await detectOrcadTarballInstall(manualRoot))!
    const manualExecve = vi.fn()
    const manualUpdater = createSupervisedOrcadTarballUpdate({
      install: manualInstall,
      argv: ['/node', '/cli/index.js', 'serve', '--supervise'],
      env: {},
      execve: manualExecve,
      log: () => undefined,
      probe: async () => null
    })
    expect(await manualUpdater.isCurrentSuperseded()).toBe(false)
    expect(await manualUpdater.reexecIfSuperseded(() => false)).toBeNull()
    expect(manualExecve).not.toHaveBeenCalled()
    expect(readFileSync(join(manualRoot, 'bin', 'orca-ide'), 'utf8')).toContain('flat-1.4.300')

    // Interrupted flat migration with committed pending-health: repairs bin/orca-ide and re-execs.
    const flatRoot = await makeTempDir('orca-interrupted-mig-')
    writeVersionedInstall(flatRoot, ['1.4.214', '1.4.285'], '1.4.285')
    await writeOrcadUpdateState(flatRoot, {
      schemaVersion: 1,
      phase: 'pending-health',
      fromVersion: '1.4.214',
      targetVersion: '1.4.285',
      previousRelease: 'releases/1.4.214',
      targetRelease: 'releases/1.4.285',
      attempts: 0,
      requestedAtMs: TEST_TIMESTAMP_MS
    })
    mkdirSync(join(flatRoot, 'orcad', 'out', 'cli'), { recursive: true })
    mkdirSync(join(flatRoot, 'runtimes', 'node-test', 'bin'), { recursive: true })
    const sel = join(flatRoot, 'out', 'main', `${ORCAD_LOCAL_SERVE_SELECTION_ENTRY}.js`)
    mkdirSync(dirname(sel), { recursive: true })
    writeFileSync(sel, '// select\n')
    writeFileSync(join(flatRoot, 'orcad', 'orcad-server.js'), '// server\n')
    writeFileSync(join(flatRoot, 'orcad', 'out', 'cli', 'index.js'), '// cli\n')
    writeFileSync(
      join(flatRoot, 'VERSION'),
      'orca 1.4.214\norcad 0.1.0+deadbeef1234\nnode 24.22.3\ntarget linux-x64-glibc\n'
    )
    writeFileSync(join(flatRoot, 'bin', 'orca-ide'), '#!/bin/sh\necho flat\n', { mode: 0o755 })
    const flatInstall = (await detectOrcadTarballInstall(flatRoot))!
    const execCalls: string[] = []
    const recoverUpdater = createSupervisedOrcadTarballUpdate({
      install: flatInstall,
      argv: ['/node', '/cli/index.js', 'serve', '--supervise'],
      env: {},
      execve: (file) => execCalls.push(file),
      log: () => undefined,
      probe: async () => null
    })
    await recoverUpdater.reexecIfSuperseded(() => false)
    expect(execCalls).toHaveLength(1)
    expect(readFileSync(join(flatRoot, 'bin', 'orca-ide'), 'utf8')).toContain(
      'exec "$root/current/bin/orca-ide" "$@"'
    )

    // Failed execve rolls back pending update and clears superseded state so old server can restart.
    const execFailRoot = await makeTempDir('orca-exec-fail-')
    writeVersionedInstall(execFailRoot, ['1.4.214', '1.4.285'], '1.4.285')
    await writeOrcadUpdateState(execFailRoot, {
      schemaVersion: 1,
      phase: 'pending-health',
      fromVersion: '1.4.214',
      targetVersion: '1.4.285',
      previousRelease: 'releases/1.4.214',
      targetRelease: 'releases/1.4.285',
      attempts: 0,
      requestedAtMs: TEST_TIMESTAMP_MS
    })
    const oldInstall = (await detectOrcadTarballInstall(
      join(execFailRoot, ORCAD_TARBALL_RELEASES_DIR, '1.4.214')
    ))!
    const failUpdater = createSupervisedOrcadTarballUpdate({
      install: oldInstall,
      argv: ['/node', '/cli/index.js', 'serve', '--supervise'],
      env: {},
      execve: () => {
        throw new Error('EACCES')
      },
      log: () => undefined,
      probe: async () => null
    })
    const reason = await failUpdater.reexecIfSuperseded(() => false)
    expect(reason).toContain('EACCES')
    expect(await failUpdater.isCurrentSuperseded()).toBe(false)
    expect(await resolveOrcadCurrentReleasePath(execFailRoot)).toBe(
      realpathSync(join(execFailRoot, ORCAD_TARBALL_RELEASES_DIR, '1.4.214'))
    )
    expect((await readOrcadUpdateState(execFailRoot))?.phase).toBe('rolled-back')
  })
})

import { once } from 'node:events'
import * as fs from 'node:fs'
import { lstat, mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnProcess } from '@orca/process-host'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type * as daemonHealth from '../../daemon/health/daemon-health'
import type * as daemonLaunchedChild from '../../daemon/launch/daemon-launched-child'
import type * as daemonPidIdentity from '../../daemon/endpoint/identity/daemon-pid-identity'
import { RuntimeFileReads } from '../../runtime/files/file-reads'
import {
  DaemonRuntimeOwnershipUnverifiableError,
  daemonRuntimeOwner,
  fenceDaemonRuntimeOwner,
  installDaemonRuntimeOwnerVerification,
  verifyDaemonRuntimeOwner
} from '../../daemon/transport/client/daemon-client-socket-connect'
import { acquireRuntimeOwnerLock, RUNTIME_OWNER_LOCK_FILE } from '../main-process-ready'

vi.mock('../main-process-state', () => ({ mainProcessState: {} }))
vi.mock('../main-window/main-process-i18n-menu', () => ({
  initializeMainProcessI18nAndMenu: vi.fn()
}))
vi.mock('../main-process-ready-foundation', () => ({ initializeReadyFoundation: vi.fn() }))
vi.mock('../main-process-ready-runtime', () => ({ initializeReadyRuntimeServices: vi.fn() }))
vi.mock('../runtime-startup/main-process-runtime-launch', () => ({
  initializeMainProcessRuntimeLaunch: vi.fn()
}))
vi.mock('../../runtime/files/chat-scratch-file-root', () => ({
  resolveRuntimeAuthorizedPath: (path: string) => Promise.resolve(path)
}))
vi.mock('node:fs', async (importOriginal) => {
  const original = await importOriginal<typeof fs>()
  return { ...original, watch: vi.fn(original.watch) }
})
vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof fs.promises>()
  return { ...original, lstat: vi.fn(original.lstat) }
})

let profile: string
beforeEach(async () => {
  profile = await mkdtemp(join(tmpdir(), 'orca-owner-'))
})
afterEach(async () => {
  vi.mocked(lstat).mockReset()
  await rm(profile, { recursive: true, force: true })
})

it('allows one owner, then a successor after release', async () => {
  const lock = await acquireRuntimeOwnerLock(profile, () => {}, 0)
  try {
    await expect(acquireRuntimeOwnerLock(profile, () => {}, 0)).rejects.toThrow('owns this profile')
  } finally {
    await lock.release()
  }
  const successor = await acquireRuntimeOwnerLock(profile, () => {}, 0)
  await successor.release()
})

it.skipIf(process.platform === 'win32')(
  'retains ownership after the file explorer previews the lock',
  async () => {
    const lock = await acquireRuntimeOwnerLock(profile, () => {}, 0)
    try {
      const resolveTarget = async () => ({
        worktree: { id: 'folder', path: profile },
        executionHostId: 'local' as const
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Authorization is stubbed and the resolver only consumes the path and host.
      const host = {
        requireStore: () => null,
        resolveRuntimeFileTarget: resolveTarget
      } as unknown as ConstructorParameters<typeof RuntimeFileReads>[0]
      const reads = new RuntimeFileReads(host)
      for (let index = 0; index < 24; index++) {
        await expect(
          reads.readFileExplorerPreview('folder', RUNTIME_OWNER_LOCK_FILE)
        ).resolves.toMatchObject({
          content: '',
          isBinary: false
        })
      }
      await expect(acquireRuntimeOwnerLock(profile, () => {}, 0)).rejects.toThrow(
        'owns this profile'
      )
    } finally {
      await lock.release()
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'retains ownership after transient stat failures',
  async () => {
    const lock = await acquireRuntimeOwnerLock(profile, fenceDaemonRuntimeOwner, 0)
    installDaemonRuntimeOwnerVerification(lock.verify)
    try {
      const failure = Object.assign(new Error('temporary stat failure'), { code: 'EIO' })
      vi.mocked(lstat).mockRejectedValueOnce(failure)
      await expect(verifyDaemonRuntimeOwner()).resolves.toBeUndefined()
      expect(daemonRuntimeOwner.aborted).toBe(false)
      await expect(acquireRuntimeOwnerLock(profile, () => {}, 0)).rejects.toThrow(
        'owns this profile'
      )

      for (let attempt = 0; attempt < 3; attempt++) {
        vi.mocked(lstat).mockRejectedValueOnce(failure)
      }
      const caught = await verifyDaemonRuntimeOwner().catch((error: unknown) => error)
      expect(caught).toBeInstanceOf(DaemonRuntimeOwnershipUnverifiableError)
      expect(caught instanceof Error ? caught.cause : undefined).toBe(failure)
      expect(daemonRuntimeOwner.aborted).toBe(false)
      await expect(acquireRuntimeOwnerLock(profile, () => {}, 0)).rejects.toThrow(
        'owns this profile'
      )
      await expect(verifyDaemonRuntimeOwner()).resolves.toBeUndefined()
    } finally {
      installDaemonRuntimeOwnerVerification(async () => {})
      await lock.release()
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'leaves the daemon and PID record untouched when owner verification exhausts its stat retries',
  async () => {
    vi.resetModules()
    const inspectIdentity = vi.fn().mockResolvedValue('match')
    const checkHealth = vi.fn()
    const launchChild = vi.fn().mockRejectedValue(new Error('reached-spawn'))
    vi.doMock('../../daemon/endpoint/identity/daemon-pid-identity', async (importOriginal) => ({
      ...(await importOriginal<typeof daemonPidIdentity>()),
      inspectDaemonProcessIdentity: inspectIdentity
    }))
    vi.doMock('../../daemon/health/daemon-health', async (importOriginal) => ({
      ...(await importOriginal<typeof daemonHealth>()),
      checkDaemonHealth: checkHealth
    }))
    vi.doMock('../../daemon/launch/daemon-launched-child', async (importOriginal) => ({
      ...(await importOriginal<typeof daemonLaunchedChild>()),
      launchDaemonChild: launchChild
    }))
    const { lstat: statLock, readFile } = await import('node:fs/promises')
    const { setAppEnvironment } = await import('../../../shared/app-lifecycle/app-environment')
    const { acquireRuntimeOwnerLock: acquire } = await import('../main-process-ready')
    const {
      DaemonRuntimeOwnershipUnverifiableError: UnverifiableError,
      daemonRuntimeOwner: owner,
      fenceDaemonRuntimeOwner: fence,
      installDaemonRuntimeOwnerVerification: installVerify,
      onDaemonRuntimeOwnerLoss: onOwnerLoss
    } = await import('../../daemon/transport/client/daemon-client-socket-connect')
    const { createOutOfProcessLauncher } =
      await import('../../daemon/launch/daemon-out-of-process-launcher')
    const { DaemonSpawner, getDaemonPidPath } = await import('../../daemon/launch/daemon-spawner')
    setAppEnvironment({
      getPath: () => profile,
      getAppPath: () => profile,
      getVersion: () => '0.0.0',
      isPackaged: () => false,
      onWillQuit: () => {},
      getAppMetrics: () => [],
      exit: () => {}
    })
    const lock = await acquire(profile, fence, 0)
    installVerify(lock.verify)
    const onLoss = vi.fn()
    const unsubscribe = onOwnerLoss(onLoss)
    const pid = 89_761
    const pidPath = getDaemonPidPath(profile)
    await writeFile(pidPath, String(pid))
    let daemonAlive = true
    const signals: NodeJS.Signals[] = []
    const realKill = process.kill
    const killSpy = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
      if (target !== pid) {
        return realKill(target, signal)
      }
      if (signal === 0) {
        if (!daemonAlive) {
          throw Object.assign(new Error('gone'), { code: 'ESRCH' })
        }
        return true
      }
      if (signal === 'SIGTERM' || signal === 'SIGKILL') {
        signals.push(signal)
        daemonAlive = false
      }
      return true
    })
    const failure = Object.assign(new Error('temporary stat failure'), { code: 'EIO' })
    let callsBeforeKillCheck = 0
    checkHealth
      .mockImplementationOnce(async () => {
        callsBeforeKillCheck = vi.mocked(statLock).mock.calls.length
        for (let attempt = 0; attempt < 3; attempt++) {
          vi.mocked(statLock).mockRejectedValueOnce(failure)
        }
        return 'unreachable'
      })
      .mockResolvedValue('unreachable')
    try {
      const spawner = new DaemonSpawner({
        runtimeDir: profile,
        launcher: createOutOfProcessLauncher(profile)
      })
      await expect(spawner.ensureRunning()).rejects.toBeInstanceOf(UnverifiableError)
      expect(statLock).toHaveBeenCalledTimes(callsBeforeKillCheck + 3)
      expect(await readFile(pidPath, 'utf8')).toBe(String(pid))
      expect(signals).toEqual([])
      expect(launchChild).not.toHaveBeenCalled()
      expect(spawner.getHandle()).toBeNull()
      expect(owner.aborted).toBe(false)
      expect(onLoss).not.toHaveBeenCalled()

      // A later tick with a good read proceeds normally.
      await expect(spawner.ensureRunning()).rejects.toThrow('reached-spawn')
      expect(signals).toEqual(['SIGTERM'])
      await expect(readFile(pidPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
      expect(launchChild).toHaveBeenCalledTimes(1)
      expect(owner.aborted).toBe(false)
      expect(onLoss).not.toHaveBeenCalled()
    } finally {
      unsubscribe()
      killSpy.mockRestore()
      installVerify(async () => {})
      await lock.release()
      vi.doUnmock('../../daemon/endpoint/identity/daemon-pid-identity')
      vi.doUnmock('../../daemon/health/daemon-health')
      vi.doUnmock('../../daemon/launch/daemon-launched-child')
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'can verify loss when a file watcher has not delivered it',
  async () => {
    const path = join(profile, RUNTIME_OWNER_LOCK_FILE)
    const silentWatcher = fs.watch(profile)
    silentWatcher.close()
    vi.mocked(fs.watch).mockReturnValueOnce(silentWatcher)
    const onLoss = vi.fn()
    const lock = await acquireRuntimeOwnerLock(profile, onLoss, 0)
    try {
      await rename(path, join(profile, 'displaced'))
      await expect(lock.verify()).rejects.toThrow('is missing')
      await writeFile(path, '')
      await expect(lock.verify()).rejects.toThrow('was replaced')
      expect(onLoss).not.toHaveBeenCalled()
      const successor = await acquireRuntimeOwnerLock(profile, () => {}, 0)
      await successor.release()
    } finally {
      await lock.release()
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'fences history writes when a watcher check exhausts its stat retries',
  async () => {
    vi.resetModules()
    const { watch } = await import('node:fs')
    const { lstat: statLock, readFile } = await import('node:fs/promises')
    const { acquireRuntimeOwnerLock: acquire } = await import('../main-process-ready')
    const { daemonRuntimeOwner: owner, fenceDaemonRuntimeOwner: fence } =
      await import('../../daemon/transport/client/daemon-client-socket-connect')
    const { TerminalHistorySessionWriter } =
      await import('../../daemon/history/storage/terminal-history-session-writer')
    const watcher = watch(profile)
    watcher.close()
    vi.mocked(watch).mockReturnValueOnce(watcher)
    const lock = await acquire(profile, fence, 0)
    try {
      const writer = new TerminalHistorySessionWriter(profile, true)
      await writeFile(writer.logPath, 'successor history')
      const onChange = vi.mocked(watch).mock.lastCall?.at(2)
      if (typeof onChange !== 'function') {
        throw new Error('Expected an ownership watcher callback')
      }
      const failure = Object.assign(new Error('temporary stat failure'), { code: 'EIO' })
      const callsBeforeChange = vi.mocked(statLock).mock.calls.length
      for (let attempt = 0; attempt < 3; attempt++) {
        vi.mocked(statLock).mockRejectedValueOnce(failure)
      }
      const fenced = once(owner, 'abort', { signal: AbortSignal.timeout(500) })
      onChange('rename', RUNTIME_OWNER_LOCK_FILE)
      await fenced
      expect(statLock).toHaveBeenCalledTimes(callsBeforeChange + 3)
      await expect(writer.appendIncrements(1, [])).rejects.toThrow('no longer owns this profile')
      expect(await readFile(writer.logPath, 'utf8')).toBe('successor history')
    } finally {
      await lock.release()
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'admits a waiting successor after its predecessor dies',
  async () => {
    const script = `
    import ffi from 'koffi';
    import { openSync } from 'node:fs';
    const fd = openSync(process.argv[1], 'a+');
    const flock = ffi.load(null).func('int flock(int fd, int operation)');
    if (flock(fd, 6) !== 0) process.exit(1);
    process.stdout.write('held');
    process.stdin.resume();
  `
    const path = join(profile, RUNTIME_OWNER_LOCK_FILE)
    const holder = spawnProcess({
      program: process.execPath,
      args: ['--input-type=module', '-e', script, path],
      stdio: 'pipe'
    })
    try {
      const [announcement] = await once(holder.stdout, 'data', {
        signal: AbortSignal.timeout(5000)
      })
      expect(String(announcement)).toBe('held')
      await expect(acquireRuntimeOwnerLock(profile, () => {}, 0)).rejects.toThrow(
        'owns this profile'
      )
      const next = acquireRuntimeOwnerLock(profile, () => {}, 5000)
      const exited = once(holder, 'exit', { signal: AbortSignal.timeout(5000) })
      holder.kill('SIGKILL')
      await exited
      const successor = await next
      await successor.release()
    } finally {
      if (holder.exitCode === null && holder.signalCode === null && holder.pid) {
        const exited = once(holder, 'exit', { signal: AbortSignal.timeout(5000) })
        holder.kill('SIGKILL')
        await exited
      }
    }
  }
)

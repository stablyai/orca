import { getEventListeners, once } from 'node:events'
import type * as fsPromises from 'node:fs/promises'
import { lstat, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { serializeTerminalCheckpointWithinLimit } from '../history/restoration/terminal-checkpoint-serializer'

const { inspectIdentity, checkHealth } = vi.hoisted(() => ({
  inspectIdentity: vi.fn(),
  checkHealth: vi.fn()
}))

vi.mock('../../startup/main-process-state', () => ({ mainProcessState: {} }))
vi.mock('../../startup/main-window/main-process-i18n-menu', () => ({
  initializeMainProcessI18nAndMenu: vi.fn()
}))
vi.mock('../../startup/main-process-ready-foundation', () => ({ initializeReadyFoundation: vi.fn() }))
vi.mock('../../startup/main-process-ready-runtime', () => ({ initializeReadyRuntimeServices: vi.fn() }))
vi.mock('../../startup/runtime-startup/main-process-runtime-launch', () => ({
  initializeMainProcessRuntimeLaunch: vi.fn()
}))

vi.mock('node:fs/promises', async (importOriginal) => {
  const original = await importOriginal<typeof fsPromises>()
  return { ...original, lstat: vi.fn(original.lstat) }
})

vi.mock(import('../endpoint/identity/daemon-pid-identity'), async (importOriginal) => ({
  ...(await importOriginal()),
  inspectDaemonProcessIdentity: inspectIdentity
}))
vi.mock(import('../health/daemon-health'), async (importOriginal) => ({
  ...(await importOriginal()),
  checkDaemonHealth: checkHealth
}))
vi.mock(
  import('../history/restoration/terminal-checkpoint-serializer'),
  async (importOriginal) => ({
    ...(await importOriginal()),
    serializeTerminalCheckpointWithinLimit: vi.fn()
  })
)

let directory: string
beforeEach(async () => {
  vi.resetModules()
  inspectIdentity.mockReset()
  checkHealth.mockReset()
  directory = await mkdtemp(join(tmpdir(), 'orca-owner-daemon-'))
  setAppEnvironment({
    getPath: () => directory,
    getAppPath: () => directory,
    getVersion: () => '0.0.0',
    isPackaged: () => false,
    onWillQuit: () => {},
    getAppMetrics: () => [],
    exit: () => {}
  })
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await rm(directory, { recursive: true, force: true })
})

it('keeps owner-loss subscriptions bounded when tokens cannot be read', async () => {
  const { DaemonClient } = await import('../transport/client/daemon-client')
  const { daemonRuntimeOwner } = await import('../transport/client/daemon-client-socket-connect')
  const client = new DaemonClient({ socketPath: join(directory, 'unused'), tokenPath: directory })
  const baseline = getEventListeners(daemonRuntimeOwner, 'abort').length
  for (let attempt = 0; attempt < 24; attempt++) {
    await expect(client.ensureConnected()).rejects.toMatchObject({ code: 'EISDIR' })
  }
  client.disconnect()
  expect(getEventListeners(daemonRuntimeOwner, 'abort')).toHaveLength(baseline)
})

it('releases owner-loss subscriptions when daemon sockets close', async () => {
  const { connectDaemonSocket, daemonRuntimeOwner } =
    await import('../transport/client/daemon-client-socket-connect')
  const { getDaemonSocketPath } = await import('./daemon-spawner')
  const { ensureDaemonSocketDir } =
    await import('../endpoint/publication/daemon-socket-endpoint-path')
  const path = getDaemonSocketPath(directory)
  ensureDaemonSocketDir(path)
  const baseline = getEventListeners(daemonRuntimeOwner, 'abort').length
  await expect(connectDaemonSocket(path, 5_000)).rejects.toThrow()

  const server = createServer((socket) => socket.end())
  try {
    const listening = once(server, 'listening')
    server.listen(path)
    await listening
    for (let attempt = 0; attempt < 3; attempt++) {
      const socket = await connectDaemonSocket(path, 5_000)
      const closed = once(socket, 'close')
      socket.destroy()
      await closed
    }
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
  expect(getEventListeners(daemonRuntimeOwner, 'abort')).toHaveLength(baseline)
})

it('leaves successor history intact when an admitted checkpoint finishes serialization', async () => {
  const { fenceDaemonRuntimeOwner } =
    await import('../transport/client/daemon-client-socket-connect')
  const { TerminalHistorySessionWriter } =
    await import('../history/storage/terminal-history-session-writer')
  const writer = new TerminalHistorySessionWriter(directory, true)
  const entered = Promise.withResolvers<void>()
  const serialized = Promise.withResolvers<string>()
  vi.mocked(serializeTerminalCheckpointWithinLimit).mockImplementationOnce(() => {
    entered.resolve()
    return serialized.promise
  })
  const checkpoint = writer.checkpoint({
    snapshotAnsi: 'old owner',
    scrollbackAnsi: '',
    rehydrateSequences: '',
    cwd: directory,
    modes: {
      bracketedPaste: false,
      mouseTracking: false,
      applicationCursor: false,
      alternateScreen: false
    },
    cols: 80,
    rows: 24,
    scrollbackLines: 0
  })
  const rejected = expect(checkpoint).rejects.toThrow('no longer owns')
  await entered.promise
  fenceDaemonRuntimeOwner()
  await writeFile(writer.checkpointPath, 'successor checkpoint')
  await writeFile(writer.logPath, 'successor output')
  serialized.resolve('predecessor checkpoint')
  await rejected
  expect(await readFile(writer.checkpointPath, 'utf8')).toBe('successor checkpoint')
  expect(await readFile(writer.logPath, 'utf8')).toBe('successor output')
})

it('uses process identity observed after ownership verification for TERM', async () => {
  const { installDaemonRuntimeOwnerVerification } =
    await import('../transport/client/daemon-client-socket-connect')
  const { killStaleDaemon } = await import('./daemon-stale-kill')
  const { getDaemonPidPath } = await import('./daemon-spawner')
  const pid = 89_761
  let incarnation = 'match'
  installDaemonRuntimeOwnerVerification(async () => {
    incarnation = 'mismatch'
  })
  inspectIdentity.mockImplementation(async () => incarnation)
  await writeFile(getDaemonPidPath(directory), String(pid))
  const realKill = process.kill
  const kill = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
    if (target === pid) {
      throw Object.assign(new Error('gone'), { code: 'ESRCH' })
    }
    return realKill(target, signal)
  })
  await killStaleDaemon(directory, join(directory, 'socket'), join(directory, 'token'), undefined, {
    probeEndpoint: async () => 'missing'
  })
  expect(kill).not.toHaveBeenCalledWith(pid, 'SIGTERM')
})

it.skipIf(process.platform === 'win32')(
  'stops a proven live daemon when the owner lock cannot be read',
  async () => {
    const { acquireRuntimeOwnerLock } = await import('../../startup/main-process-ready')
    const { daemonRuntimeOwner, fenceDaemonRuntimeOwner, installDaemonRuntimeOwnerVerification } =
      await import('../transport/client/daemon-client-socket-connect')
    const { killStaleDaemon } = await import('./daemon-stale-kill')
    const { getDaemonPidPath } = await import('./daemon-spawner')
    const lock = await acquireRuntimeOwnerLock(directory, fenceDaemonRuntimeOwner, 0)
    installDaemonRuntimeOwnerVerification(lock.verify)
    const pid = 89_761
    const pidPath = getDaemonPidPath(directory)
    try {
      await writeFile(pidPath, String(pid))
      inspectIdentity.mockResolvedValue('match')
      vi.mocked(lstat).mockRejectedValueOnce(Object.assign(new Error('unreadable'), { code: 'EIO' }))
      const realKill = process.kill
      const kill = vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
        if (target === pid) {
          if (signal === 'SIGTERM') {
            return true
          }
          throw Object.assign(new Error('gone'), { code: 'ESRCH' })
        }
        return realKill(target, signal)
      })
      await expect(
        killStaleDaemon(directory, join(directory, 'socket'), join(directory, 'token'), undefined, {
          probeEndpoint: async () => 'missing'
        })
      ).resolves.toEqual({ killed: true, liveOwnerSurvived: false })
      expect(kill).toHaveBeenCalledWith(pid, 'SIGTERM')
      expect(daemonRuntimeOwner.aborted).toBe(false)
      await expect(readFile(pidPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await lock.release()
    }
  }
)

it.skipIf(process.platform === 'win32')('fences daemon cleanup after the owner lock is replaced', async () => {
  const { acquireRuntimeOwnerLock, RUNTIME_OWNER_LOCK_FILE } =
    await import('../../startup/main-process-ready')
  const { fenceDaemonRuntimeOwner, installDaemonRuntimeOwnerVerification } =
    await import('../transport/client/daemon-client-socket-connect')
  const { killStaleDaemon } = await import('./daemon-stale-kill')
  const { getDaemonPidPath } = await import('./daemon-spawner')
  const lock = await acquireRuntimeOwnerLock(directory, fenceDaemonRuntimeOwner, 0)
  installDaemonRuntimeOwnerVerification(lock.verify)
  try {
    await writeFile(getDaemonPidPath(directory), '89761')
    await rename(join(directory, RUNTIME_OWNER_LOCK_FILE), join(directory, 'displaced'))
    await writeFile(join(directory, RUNTIME_OWNER_LOCK_FILE), '')
    await expect(killStaleDaemon(directory, join(directory, 'socket'), join(directory, 'token')))
      .rejects.toThrow('no longer owns')
    expect(inspectIdentity).not.toHaveBeenCalled()
  } finally {
    await lock.release()
  }
})

it.each(['inspection', 'TERM grace'])(
  'stops PID-based cleanup after loss during %s',
  async (phase) => {
    const { fenceDaemonRuntimeOwner } =
      await import('../transport/client/daemon-client-socket-connect')
    const { killStaleDaemon } = await import('./daemon-stale-kill')
    const { getDaemonPidPath } = await import('./daemon-spawner')
    const pid = 89_761
    const pidPath = getDaemonPidPath(directory)
    await writeFile(pidPath, String(pid))
    const entered = Promise.withResolvers<void>()
    const identity = Promise.withResolvers<'match'>()
    inspectIdentity.mockImplementation(() => {
      if (phase === 'inspection') {
        entered.resolve()
        return identity.promise
      }
      return Promise.resolve('match')
    })
    const signals: NodeJS.Signals[] = []
    const realKill = process.kill
    vi.spyOn(process, 'kill').mockImplementation((target, signal) => {
      if (target !== pid) {
        return realKill(target, signal)
      }
      if (signal === 'SIGTERM' || signal === 'SIGKILL') {
        signals.push(signal)
        entered.resolve()
      }
      return true
    })

    const cleanup = killStaleDaemon(directory, join(directory, 'socket'), join(directory, 'token'))
    const rejected = expect(cleanup).rejects.toThrow(/no longer owns|aborted/)
    await entered.promise
    fenceDaemonRuntimeOwner()
    identity.resolve('match')
    await rejected
    expect(signals).toEqual(phase === 'inspection' ? [] : ['SIGTERM'])
    expect(await readFile(pidPath, 'utf8')).toBe(String(pid))
  }
)

it('closes the temporary adoption connection and leaves replacement unstarted on a lost reply', async () => {
  const { fenceDaemonRuntimeOwner } =
    await import('../transport/client/daemon-client-socket-connect')
  const { createOutOfProcessLauncher } = await import('./daemon-out-of-process-launcher')
  const { DaemonSpawner, getDaemonSocketPath, getDaemonTokenPath } =
    await import('./daemon-spawner')
  const socketPath = getDaemonSocketPath(directory)
  const { ensureDaemonSocketDir } =
    await import('../endpoint/publication/daemon-socket-endpoint-path')
  ensureDaemonSocketDir(socketPath)
  await writeFile(getDaemonTokenPath(directory), 'test-token')
  const hello = Promise.withResolvers<void>()
  const disconnected = Promise.withResolvers<void>()
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once('data', () => hello.resolve())
    socket.on('close', () => {
      sockets.delete(socket)
      disconnected.resolve()
    })
  })
  try {
    const listening = once(server, 'listening')
    server.listen(socketPath)
    await listening
    const spawner = new DaemonSpawner({
      runtimeDir: directory,
      launcher: createOutOfProcessLauncher(directory)
    })
    const rejected = expect(spawner.ensureRunning()).rejects.toThrow('no longer owns')
    await hello.promise
    fenceDaemonRuntimeOwner()
    await Promise.all([rejected, disconnected.promise])
    expect(checkHealth).not.toHaveBeenCalled()
    expect(spawner.getHandle()).toBeNull()
  } finally {
    for (const socket of sockets) {
      socket.destroy()
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

it('prevents an in-flight replacement from reaching PID cleanup or publishing a daemon', async () => {
  const { fenceDaemonRuntimeOwner } =
    await import('../transport/client/daemon-client-socket-connect')
  const { createOutOfProcessLauncher } = await import('./daemon-out-of-process-launcher')
  const { DaemonSpawner, getDaemonPidPath } = await import('./daemon-spawner')
  const entered = Promise.withResolvers<void>()
  const health = Promise.withResolvers<'unreachable'>()
  checkHealth.mockImplementation(() => {
    entered.resolve()
    return health.promise
  })
  const pidPath = getDaemonPidPath(directory)
  await writeFile(pidPath, '89761')
  const spawner = new DaemonSpawner({
    runtimeDir: directory,
    launcher: createOutOfProcessLauncher(directory)
  })
  const rejected = expect(spawner.ensureRunning()).rejects.toThrow('no longer owns')
  await entered.promise
  fenceDaemonRuntimeOwner()
  health.resolve('unreachable')
  await rejected
  expect(inspectIdentity).not.toHaveBeenCalled()
  expect(await readFile(pidPath, 'utf8')).toBe('89761')
  expect(spawner.getHandle()).toBeNull()
  await expect(spawner.ensureRunning()).rejects.toThrow('no longer owns')
})

it.each([false, true])(
  'keeps checkpoint retries bound to ownership (fenced = %s)',
  async (fenced) => {
    const { fenceDaemonRuntimeOwner } =
      await import('../transport/client/daemon-client-socket-connect')
    const { DaemonPtyAdapter } = await import('../providers/adapter/daemon-pty-adapter')
    const { DaemonSpawner } = await import('./daemon-spawner')
    const { getDaemonSpawner, installDaemonProvider, shutdownDaemon } =
      await import('../providers/lifecycle/daemon-provider-state')
    vi.useFakeTimers()
    const entered = Promise.withResolvers<void>()
    const result = Promise.withResolvers<'retryable'>()

    class CheckpointAdapter extends DaemonPtyAdapter {
      begin(): void {
        this.activeSessionIds.add('terminal')
        this.sessionsNeedingFullCheckpoint.add('terminal')
        vi.spyOn(this.client, 'request').mockResolvedValue({ snapshot: { cwd: directory }, seq: 1 })
        vi.spyOn(this.historyManager!, 'checkpoint')
          .mockImplementationOnce(() => {
            entered.resolve()
            return result.promise
          })
          .mockResolvedValue('committed')
        this.markSessionDirty('terminal')
      }

      callCount(): number {
        return vi.mocked(this.historyManager!.checkpoint).mock.calls.length
      }
    }

    const shutdown = vi.fn().mockResolvedValue(undefined)
    const spawner = new DaemonSpawner({
      runtimeDir: directory,
      launcher: async () => ({ adopted: true, shutdown })
    })
    await spawner.ensureRunning()
    const adapter = new CheckpointAdapter({
      socketPath: join(directory, 'socket'),
      tokenPath: join(directory, 'token'),
      historyPath: join(directory, 'history')
    })
    installDaemonProvider(spawner, adapter)
    adapter.begin()
    await vi.advanceTimersByTimeAsync(5000)
    await entered.promise
    if (fenced) {
      fenceDaemonRuntimeOwner()
      expect(getDaemonSpawner()).toBeNull()
      await shutdownDaemon()
      // A restart or a caller retaining the old handle cannot re-acquire shutdown authority.
      await spawner.shutdown()
      expect(shutdown).not.toHaveBeenCalled()
    }
    result.resolve('retryable')
    await vi.advanceTimersByTimeAsync(600_000)
    expect(adapter.callCount()).toBe(fenced ? 1 : 2)
    expect(vi.getTimerCount()).toBe(0)
    if (!fenced) {
      await shutdownDaemon()
      expect(shutdown).toHaveBeenCalledTimes(1)
    }
  }
)

import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, type Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'

const { inspectIdentity, checkHealth } = vi.hoisted(() => ({
  inspectIdentity: vi.fn(),
  checkHealth: vi.fn()
}))

vi.mock(import('../endpoint/identity/daemon-pid-identity'), async (importOriginal) => ({
  ...(await importOriginal()),
  inspectDaemonProcessIdentity: inspectIdentity
}))
vi.mock(import('../health/daemon-health'), async (importOriginal) => ({
  ...(await importOriginal()),
  checkDaemonHealth: checkHealth
}))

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

it.each(['inspection', 'TERM grace'])(
  'stops PID-based cleanup after loss during %s',
  async (phase) => {
    const { fenceDaemonRuntimeOwner } = await import('./daemon-runtime-ownership')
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
  const { fenceDaemonRuntimeOwner } = await import('./daemon-runtime-ownership')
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
  const { fenceDaemonRuntimeOwner } = await import('./daemon-runtime-ownership')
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
    const { fenceDaemonRuntimeOwner } = await import('./daemon-runtime-ownership')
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

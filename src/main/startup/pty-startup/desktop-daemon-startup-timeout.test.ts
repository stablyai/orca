import { EventEmitter } from 'node:events'
import type { ChildProcess } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { spawnDaemonChildProcess } from '../../daemon/launch/daemon-launched-child-spawn'
import { startTerminalRuntimeStartupServices } from './main-process-pty-startup'

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.4.311',
    getPath: () => os.tmpdir(),
    getAppPath: () => process.cwd(),
    isPackaged: false
  }
}))

vi.mock('../../daemon/process-scopes/daemon-cgroup-scope', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isDurableDaemonScopeSupported: vi.fn().mockResolvedValue(false)
}))

vi.mock('../../daemon/launch/daemon-launched-child-spawn', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  spawnDaemonChildProcess: vi.fn(),
  usesBunAotForDaemonChild: vi.fn().mockReturnValue(false),
  resolveAotDaemonRustPtyHostBin: vi.fn().mockResolvedValue(undefined)
}))

vi.mock('../../telemetry/client', () => ({
  track: vi.fn()
}))

const FAKE_DAEMON_PID = 4_242_425

type FakeDaemonChild = EventEmitter & {
  pid: number
  stderr: EventEmitter & { destroy: ReturnType<typeof vi.fn> }
  connected: boolean
  exitCode: number | null
  signalCode: NodeJS.Signals | null
  killed: boolean
  disconnect: ReturnType<typeof vi.fn>
  unref: ReturnType<typeof vi.fn>
}

function createSilentDaemonChild(): FakeDaemonChild {
  const fields: Omit<FakeDaemonChild, keyof EventEmitter> = {
    pid: FAKE_DAEMON_PID,
    stderr: Object.assign(new EventEmitter(), { destroy: vi.fn() }),
    connected: true,
    exitCode: null,
    signalCode: null,
    killed: false,
    disconnect: vi.fn(() => {
      child.connected = false
    }),
    unref: vi.fn()
  }
  const child: FakeDaemonChild = Object.assign(new EventEmitter(), fields)
  return child
}

describe('desktop terminal daemon startup timeout', () => {
  const originalPlatform = process.platform
  let userDataDir = ''

  beforeEach(() => {
    userDataDir = mkdtempSync(join(os.tmpdir(), 'orca-desktop-daemon-timeout-'))
    setAppEnvironment({
      isPackaged: () => false,
      getPath: () => userDataDir,
      getAppPath: () => process.cwd(),
      getVersion: () => '1.4.311',
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  })

  afterEach(() => {
    Object.defineProperty(process, 'platform', { configurable: true, value: originalPlatform })
    vi.useRealTimers()
    vi.restoreAllMocks()
    rmSync(userDataDir, { recursive: true, force: true })
  })

  async function launchHangingDesktopDaemon(platform: NodeJS.Platform) {
    Object.defineProperty(process, 'platform', { configurable: true, value: platform })
    const child = createSilentDaemonChild()
    let resolveSpawned!: () => void
    const childSpawned = new Promise<void>((resolve) => {
      resolveSpawned = resolve
    })
    vi.mocked(spawnDaemonChildProcess).mockImplementation(() => {
      resolveSpawned()
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake implementing the ChildProcess surface observed by launchDaemonChildAttempt and terminateLaunchedDaemonChild.
      return child as unknown as ChildProcess
    })

    const signalsSent: (string | number | undefined)[] = []
    vi.spyOn(process, 'kill').mockImplementation((pid, signal) => {
      expect(pid).toBe(FAKE_DAEMON_PID)
      signalsSent.push(signal)
      child.killed = true
      child.signalCode = 'SIGTERM'
      child.emit('exit', null, 'SIGTERM')
      return true
    })

    const errorLogs: string[] = []
    vi.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
      errorLogs.push(args.map(String).join(' '))
    })

    vi.spyOn(agentHookServer, 'start').mockResolvedValue(undefined)
    const services = startTerminalRuntimeStartupServices()
    let providerSettled = false
    void services.localPtyProviderReady.then(() => {
      providerSettled = true
    })

    await childSpawned
    // Let launchDaemonChildAttempt register its readiness timer after spawn returns.
    await Promise.resolve()

    return {
      services,
      signalsSent,
      errorLogs,
      isProviderSettled: () => providerSettled
    }
  }

  it('gives Windows desktop daemon startup the 30 s budget before timing out and terminating the child', async () => {
    const run = await launchHangingDesktopDaemon('win32')

    await vi.advanceTimersByTimeAsync(10_000)
    expect(run.isProviderSettled()).toBe(false)
    expect(run.signalsSent).toEqual([])
    expect(run.errorLogs).toEqual([])

    await vi.advanceTimersByTimeAsync(19_999)
    expect(run.isProviderSettled()).toBe(false)
    expect(run.signalsSent).toEqual([])

    await vi.advanceTimersByTimeAsync(1)
    await run.services.localPtyReady

    expect(run.signalsSent).toEqual(['SIGTERM'])
    expect(run.errorLogs).toEqual([expect.stringContaining('Reason: Daemon startup timed out')])
  })

  it.each(['linux', 'darwin'] as const)(
    'keeps the 10 s daemon startup timeout on %s',
    async (platform) => {
      const run = await launchHangingDesktopDaemon(platform)

      await vi.advanceTimersByTimeAsync(9_999)
      expect(run.isProviderSettled()).toBe(false)
      expect(run.signalsSent).toEqual([])

      await vi.advanceTimersByTimeAsync(1)
      await run.services.localPtyReady

      expect(run.signalsSent).toEqual(['SIGTERM'])
      expect(run.errorLogs).toEqual([expect.stringContaining('Reason: Daemon startup timed out')])
    }
  )
})

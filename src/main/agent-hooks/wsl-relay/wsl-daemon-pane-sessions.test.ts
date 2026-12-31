import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SessionInfo } from '../../daemon/protocol/daemon-session-info'
import { DaemonPtyAdapter } from '../../daemon/providers/adapter/daemon-pty-adapter'
import { getDaemonProvider } from '../../daemon/providers/lifecycle/daemon-provider-state'
import { DaemonPtyRouter } from '../../daemon/providers/routing/daemon-pty-router'
import type * as WslBackgroundDistroGate from '../../wsl/discovery/wsl-background-distro-gate'
import { isWslDistroRunning } from '../../wsl/discovery/wsl-background-distro-gate'
import type { BlockedWslDistro } from '../../wsl/filesystem/wsl-path-blocked-distro'
import { loadWslHookRelayManager } from './lazy-wsl-hook-relay'
import { restoreDaemonWslHookRelays } from './wsl-daemon-pane-sessions'
import { WslHookRelayManager } from './wsl-hook-relay-manager'

vi.mock('../../daemon/providers/lifecycle/daemon-provider-state', () => ({
  getDaemonProvider: vi.fn(),
  listLiveDaemonSessions: vi.fn()
}))

vi.mock('../../wsl/discovery/wsl-background-distro-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof WslBackgroundDistroGate>()),
  isWslDistroRunning: vi.fn()
}))

vi.mock('./lazy-wsl-hook-relay', () => ({
  loadWslHookRelayManager: vi.fn()
}))

const session = (overrides: Partial<SessionInfo>): SessionInfo => ({
  sessionId: 'sess-1',
  state: 'running',
  shellState: 'ready',
  isAlive: true,
  pid: 100,
  cwd: null,
  cols: 80,
  rows: 24,
  createdAt: 1,
  ...overrides
})

const adaptersToDispose: DaemonPtyRouter[] = []
const managersToDispose: WslHookRelayManager[] = []

const makeAdapter = (listSessions: () => Promise<SessionInfo[]>): DaemonPtyAdapter => {
  const adapter = new DaemonPtyAdapter({
    socketPath: '/nonexistent/daemon.sock',
    tokenPath: '/nonexistent/daemon.token'
  })
  vi.spyOn(adapter, 'listSessions').mockImplementation(listSessions)
  return adapter
}

const makeRouter = (
  current: () => Promise<SessionInfo[]>,
  legacy: (() => Promise<SessionInfo[]>)[] = []
): DaemonPtyRouter => {
  const router = new DaemonPtyRouter({
    current: makeAdapter(current),
    legacy: legacy.map(makeAdapter)
  })
  adaptersToDispose.push(router)
  return router
}

afterEach(() => {
  vi.clearAllMocks()
  while (adaptersToDispose.length > 0) {
    adaptersToDispose.pop()?.dispose()
  }
  while (managersToDispose.length > 0) {
    managersToDispose.pop()?.disposeAll()
  }
})

describe('restoreDaemonWslHookRelays', () => {
  it('reconciles mixed daemon generations, deduplicates spelling, distinguishes null from missing distro, and skips stopped distros', async () => {
    const router = makeRouter(
      async () => [
        session({ sessionId: 'live-upper', wslDistro: 'Ubuntu' }),
        session({ sessionId: 'blank', wslDistro: '   ' }),
        session({ sessionId: 'dead', isAlive: false, state: 'exited', wslDistro: 'DeadDistro' }),
        session({ sessionId: 'exiting', state: 'exiting', wslDistro: 'ExitingDistro' }),
        session({
          sessionId: 'explicit-null',
          wslDistro: null,
          cwd: '\\\\wsl.localhost\\WindowsOwned\\home\\u'
        })
      ],
      [
        async () => {
          throw new Error('legacy daemon unreachable')
        },
        async () => [
          session({ sessionId: 'live-lower', wslDistro: 'ubuntu' }),
          session({ sessionId: 'live-padded', wslDistro: ' UBUNTU ' }),
          session({
            sessionId: 'legacy-unc',
            cwd: '\\\\wsl.localhost\\LegacyUnc\\home\\u'
          }),
          session({ sessionId: 'stopped', wslDistro: 'StoppedDistro' })
        ]
      ]
    )
    vi.mocked(getDaemonProvider).mockReturnValue(router)

    const manager = new WslHookRelayManager()
    managersToDispose.push(manager)
    const ensureForDistro = vi.spyOn(manager, 'ensureForDistro').mockResolvedValue(undefined)
    vi.mocked(loadWslHookRelayManager).mockResolvedValue(manager)

    const runningChecks: { distro: string; startedAfter: number | undefined }[] = []
    vi.mocked(isWslDistroRunning).mockImplementation(async (distro, options) => {
      runningChecks.push({ distro, startedAfter: options?.startedAfter })
      return distro.toLowerCase() !== 'stoppeddistro'
    })

    await restoreDaemonWslHookRelays(router)

    expect(runningChecks.map((check) => check.distro.toLowerCase()).sort()).toEqual([
      'legacyunc',
      'stoppeddistro',
      'ubuntu'
    ])
    const startedAfterValues = new Set(runningChecks.map((check) => check.startedAfter))
    expect(startedAfterValues.size).toBe(1)
    expect(typeof runningChecks[0]?.startedAfter).toBe('number')

    expect(
      ensureForDistro.mock.calls.map(([distro]) => String(distro).toLowerCase()).sort()
    ).toEqual(['legacyunc', 'ubuntu'])
  })

  it('starts nothing when status hooks are disabled', async () => {
    const router = makeRouter(async () => [session({ sessionId: 'live', wslDistro: 'Ubuntu' })])
    vi.mocked(getDaemonProvider).mockReturnValue(router)
    vi.mocked(isWslDistroRunning).mockResolvedValue(true)

    let hooksEnabled = false
    const blockedForExec = vi.fn(
      async (distro: string | null | undefined): Promise<BlockedWslDistro | null> => ({
        distro: distro ?? 'Ubuntu',
        state: 'stopped'
      })
    )
    const spawnRelay = vi.fn()
    const manager = new WslHookRelayManager({
      platform: () => 'win32',
      remoteHooksEnabled: () => true,
      managedHookSettings: () => ({ agentStatusHooksEnabled: hooksEnabled }),
      hookCoordsEnv: () => ({ ORCA_AGENT_HOOK_PORT: '12345', ORCA_AGENT_HOOK_TOKEN: 'tok' }),
      blockedForExec,
      spawnRelay
    })
    managersToDispose.push(manager)
    vi.mocked(loadWslHookRelayManager).mockResolvedValue(manager)

    await restoreDaemonWslHookRelays(router)
    expect(blockedForExec).not.toHaveBeenCalled()
    expect(spawnRelay).not.toHaveBeenCalled()

    hooksEnabled = true
    await restoreDaemonWslHookRelays(router)
    expect(blockedForExec).toHaveBeenCalledWith('Ubuntu')
  })

  it('skips relay loading and WSL checks when no live WSL terminals exist or the provider changed', async () => {
    const router = makeRouter(async () => [
      session({ sessionId: 'win', wslDistro: null, cwd: 'C:\\repo' }),
      session({ sessionId: 'dead', isAlive: false, state: 'exited', wslDistro: 'Ubuntu' }),
      session({ sessionId: 'exiting', state: 'exiting', wslDistro: 'Debian' })
    ])
    vi.mocked(getDaemonProvider).mockReturnValue(router)

    await restoreDaemonWslHookRelays(router)
    expect(loadWslHookRelayManager).not.toHaveBeenCalled()
    expect(isWslDistroRunning).not.toHaveBeenCalled()

    const replaced = makeRouter(async () => [session({ sessionId: 'live', wslDistro: 'Ubuntu' })])
    vi.mocked(getDaemonProvider).mockReturnValue(router)

    await restoreDaemonWslHookRelays(replaced)
    expect(loadWslHookRelayManager).not.toHaveBeenCalled()
    expect(isWslDistroRunning).not.toHaveBeenCalled()
  })

  it('starts nothing when the daemon provider is replaced while the running-distro check is outstanding', async () => {
    const initial = makeRouter(async () => [session({ sessionId: 'live', wslDistro: 'Ubuntu' })])
    const replacement = makeRouter(async () => [])
    vi.mocked(getDaemonProvider).mockReturnValue(initial)

    const manager = new WslHookRelayManager()
    managersToDispose.push(manager)
    const ensureForDistro = vi.spyOn(manager, 'ensureForDistro').mockResolvedValue(undefined)
    vi.mocked(loadWslHookRelayManager).mockResolvedValue(manager)

    const runningProbe = Promise.withResolvers<boolean>()
    vi.mocked(isWslDistroRunning).mockImplementationOnce(() => runningProbe.promise)

    const restore = restoreDaemonWslHookRelays(initial)
    await vi.waitFor(() => {
      expect(isWslDistroRunning).toHaveBeenCalledWith('Ubuntu', expect.any(Object))
    })

    // Terminal service restarts and commits an empty replacement while the probe is in flight.
    vi.mocked(getDaemonProvider).mockReturnValue(replacement)
    runningProbe.resolve(true)
    await restore

    expect(ensureForDistro).not.toHaveBeenCalled()
  })
})

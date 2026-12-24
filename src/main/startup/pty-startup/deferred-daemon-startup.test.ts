import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { toAppSshPtyId } from '../../../shared/remote-runtime/ssh/ssh-pty-id'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { daemonRuntimeDirFor } from '../../daemon/endpoint/publication/daemon-runtime-dir'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath
} from '../../daemon/launch/daemon-spawner'
import { relayRuntimeDirFor } from '../../daemon/provider-relay/lazy-relay-daemon-host'
import { initDaemonPtyProvider } from '../../daemon/providers/lifecycle/daemon-provider-init'
import {
  canRecoverPersistentLocalPtys,
  daemonOwnsFreshPersistentPtys,
  canStartDeferredDaemonForManualRestart,
  disconnectDaemon,
  ensureDaemonPtyProviderInitialized,
  getDaemonProvider,
  getInFlightDaemonProviderInit,
  installDaemonProvider,
  isDeferredDaemonIdleAndEligible,
  isDeferredDaemonInitPending,
  isDeferredDaemonProvenEmpty,
  registerDeferredDaemonProviderInitializer,
  shutdownDaemon,
  startDeferredDaemonForManualRestart
} from '../../daemon/providers/lifecycle/daemon-provider-state'
import { ensureDeferredDaemonProviderInitialized } from '../../daemon/providers/lifecycle/daemon-provider-lazy-init'
import { clearHostQuitPending, markHostQuitPending } from '../quit/host-shutdown-state'
import type { DaemonProvider } from '../../daemon/providers/lifecycle/daemon-provider-routing'
import { DaemonRelayServer } from '../../daemon/server/daemon-relay-server'
import {
  createLocalPtyStartupPromises,
  LocalPtyHostShuttingDownError
} from '../../ipc/pty/provider/local-startup-promises'
import type { Store } from '../../persistence/loading-store/store'
import { mainProcessState as state } from '../main-process-state'
import { shouldDeferDesktopDaemonStartup } from './daemon-startup-probes'
import { startTerminalRuntimeStartupServices } from './main-process-pty-startup'

vi.mock('electron', () => ({
  app: {
    getVersion: () => '1.4.311',
    getPath: () => os.tmpdir(),
    getAppPath: () => process.cwd(),
    isPackaged: false
  }
}))

vi.mock('../../daemon/providers/lifecycle/daemon-provider-init', () => ({
  initDaemonPtyProvider: vi.fn()
}))

vi.mock('../../telemetry/client', () => ({
  track: vi.fn()
}))

function createMockStore(
  layoutsByTabId: Record<string, { ptyIdsByLeafId?: Record<string, string> }> = {}
): Store {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implementing only the Store methods read by daemon-startup-probes and main-process-pty-startup.
  return {
    getAllWorkspaceSessionPartitionIds: () => [LOCAL_EXECUTION_HOST_ID],
    getWorkspaceSession: () => ({
      terminalLayoutsByTabId: layoutsByTabId,
      tabsByWorktree: {}
    }),
    getSettings: () => ({}),
    onSettingsChanged: () => () => {}
  } as unknown as Store
}

function createFakeDaemonProvider(): DaemonProvider {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test stub implementing only the DaemonProvider methods exercised by install/disconnect lifecycle invariants.
  return {
    disconnectOnly: vi.fn(async () => {}),
    dispose: vi.fn(),
    probePtyLiveness: vi.fn(async () => false)
  } as unknown as DaemonProvider
}

describe('deferred desktop daemon startup and lazy single-flight initialization', () => {
  const originalStore = state.store
  const originalServeMode = state.isServeMode
  let userDataDir = ''
  let liveServer: DaemonRelayServer | null = null

  beforeEach(async () => {
    userDataDir = await mkdtemp(join(os.tmpdir(), 'orca-deferred-daemon-'))
    // Retained Codex panes use the hook user-data path outside Electron.
    vi.stubEnv('ORCA_USER_DATA_PATH', userDataDir)
    setAppEnvironment({
      isPackaged: () => false,
      getPath: () => userDataDir,
      getAppPath: () => process.cwd(),
      getVersion: () => '1.4.311',
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    state.isServeMode = false
    state.store = createMockStore()
    vi.spyOn(agentHookServer, 'start').mockResolvedValue(undefined)
    vi.mocked(initDaemonPtyProvider).mockReset()
  })

  afterEach(async () => {
    clearHostQuitPending()
    await disconnectDaemon()
    state.store = originalStore
    state.isServeMode = originalServeMode
    if (liveServer) {
      await liveServer.shutdown().catch(() => {})
      liveServer = null
    }
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    await rm(userDataDir, { recursive: true, force: true })
  })

  it('defers orcad on clean idle boot and coalesces concurrent lazy starts into one init', async () => {
    const fakeProvider = createFakeDaemonProvider()
    let releaseInit!: () => void
    const initGate = new Promise<void>((resolve) => {
      releaseInit = resolve
    })
    vi.mocked(initDaemonPtyProvider).mockImplementation(async () => {
      await initGate
      installDaemonProvider(null, fakeProvider)
    })

    const services = startTerminalRuntimeStartupServices()
    await services.localPtyReady

    expect(initDaemonPtyProvider).not.toHaveBeenCalled()
    expect(getDaemonProvider()).toBeNull()
    expect(daemonOwnsFreshPersistentPtys()).toBe(true)
    expect(isDeferredDaemonInitPending()).toBe(true)
    expect(canRecoverPersistentLocalPtys()).toBe(true)
    expect(getInFlightDaemonProviderInit()).toBeUndefined()

    const { getLocalPtyStartupPromise, getLocalPtyProviderStartupPromise } =
      createLocalPtyStartupPromises({
        awaitLocalPtyStartup: () => services.localPtyReady,
        awaitLocalPtyProviderStartup: () => services.localPtyProviderReady
      })
    // Read-only provider startup waits must never trigger lazy spawn.
    await getLocalPtyProviderStartupPromise(LOCAL_EXECUTION_HOST_ID)
    expect(initDaemonPtyProvider).not.toHaveBeenCalled()

    // Concurrent local terminal spawns share one single-flight daemon init.
    const spawnWait1 = getLocalPtyStartupPromise(LOCAL_EXECUTION_HOST_ID)
    const spawnWait2 = getLocalPtyStartupPromise(LOCAL_EXECUTION_HOST_ID)
    const directWait = ensureDaemonPtyProviderInitialized()

    await vi.waitFor(() => expect(initDaemonPtyProvider).toHaveBeenCalledTimes(1))
    expect(getInFlightDaemonProviderInit()).toBeDefined()

    releaseInit()
    await Promise.all([spawnWait1, spawnWait2, directWait])

    expect(initDaemonPtyProvider).toHaveBeenCalledTimes(1)
    expect(getDaemonProvider()).toBe(fakeProvider)
    expect(isDeferredDaemonInitPending()).toBe(false)
    expect(canRecoverPersistentLocalPtys()).toBe(true)
  })

  it('starts eagerly when persisted local PTYs, serve mode, or live daemon/relay sockets exist', async () => {
    expect(
      await shouldDeferDesktopDaemonStartup({
        isServeMode: false,
        store: createMockStore({
          'tab-ssh': { ptyIdsByLeafId: { 'leaf-1': toAppSshPtyId('conn-1', 'pty-1') } }
        }),
        hasRetainedCodexPane: false
      })
    ).toBe(true)

    expect(
      await shouldDeferDesktopDaemonStartup({
        isServeMode: false,
        store: createMockStore({
          'tab-local': { ptyIdsByLeafId: { 'leaf-1': 'pty-local-1' } }
        }),
        hasRetainedCodexPane: false
      })
    ).toBe(false)

    expect(
      await shouldDeferDesktopDaemonStartup({
        isServeMode: true,
        store: createMockStore(),
        hasRetainedCodexPane: false
      })
    ).toBe(false)

    if (process.platform !== 'win32') {
      const primaryRuntimeDir = daemonRuntimeDirFor(userDataDir)
      const relayDir = relayRuntimeDirFor(primaryRuntimeDir)
      await mkdir(relayDir, { recursive: true, mode: 0o700 })
      liveServer = new DaemonRelayServer({
        socketPath: getDaemonSocketPath(relayDir),
        tokenPath: getDaemonTokenPath(relayDir),
        pidPath: getDaemonPidPath(relayDir),
        launchNonce: randomUUID(),
        startedAtMs: 1_700_000_000_000
      })
      await liveServer.start()

      expect(
        await shouldDeferDesktopDaemonStartup({
          isServeMode: false,
          store: createMockStore(),
          hasRetainedCodexPane: false
        })
      ).toBe(false)
    }
  })

  it('retries interrupted eager adoption on the first launch after a quit veto', async () => {
    state.store = createMockStore({ restored: { ptyIdsByLeafId: { leaf: 'local-pty' } } })
    const provider = createFakeDaemonProvider()
    const adopting = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    vi.mocked(initDaemonPtyProvider).mockImplementation(async (_signal, options) => {
      adopting.resolve()
      await resume.promise
      if (options?.shouldInstall?.()) {
        installDaemonProvider(null, provider)
      }
    })
    const services = startTerminalRuntimeStartupServices()
    await adopting.promise
    markHostQuitPending()
    resume.resolve()
    await services.localPtyReady
    expect(getDaemonProvider()).toBeNull()
    clearHostQuitPending()
    const { getLocalPtyStartupPromise } = createLocalPtyStartupPromises()
    await getLocalPtyStartupPromise()
    expect(getDaemonProvider()).toBe(provider)
  })

  it('never spawns during quit on a deferred boot and aborts in-flight lazy init on shutdown', async () => {
    const services = startTerminalRuntimeStartupServices()
    await services.localPtyReady
    expect(isDeferredDaemonInitPending()).toBe(true)

    await disconnectDaemon()
    expect(initDaemonPtyProvider).not.toHaveBeenCalled()
    expect(isDeferredDaemonInitPending()).toBe(false)
    expect(canRecoverPersistentLocalPtys()).toBe(false)
    expect(await ensureDaemonPtyProviderInitialized()).toBeNull()
    expect(initDaemonPtyProvider).not.toHaveBeenCalled()

    // Re-arm deferred boot and race shutdownDaemon() against an in-flight lazy init.
    let observedSignal: AbortSignal | undefined
    vi.mocked(initDaemonPtyProvider).mockImplementation(async (signal) => {
      observedSignal = signal
      await new Promise<void>((resolve) => {
        if (signal?.aborted) {
          resolve()
          return
        }
        signal?.addEventListener('abort', () => resolve(), { once: true })
      })
    })
    const services2 = startTerminalRuntimeStartupServices()
    await services2.localPtyReady
    const lazyPromise = ensureDaemonPtyProviderInitialized()
    await vi.waitFor(() => expect(observedSignal).toBeDefined())

    await shutdownDaemon()
    expect(observedSignal?.aborted).toBe(true)
    expect(observedSignal?.reason).toBe('shutdown-kill')
    expect(await lazyPromise).toBeNull()
    expect(getDaemonProvider()).toBeNull()
  })

  it('fences local spawn admission reversibly on before-quit and allows manual retry after transient failure', async () => {
    const fakeProvider = createFakeDaemonProvider()
    let calls = 0
    vi.mocked(initDaemonPtyProvider).mockImplementation(async () => {
      calls += 1
      if (calls === 1) {
        throw new Error('transient launch failure')
      }
      installDaemonProvider(null, fakeProvider)
    })

    const services = startTerminalRuntimeStartupServices()
    await services.localPtyReady
    expect(isDeferredDaemonIdleAndEligible()).toBe(true)
    expect(await isDeferredDaemonProvenEmpty()).toBe(true)

    const { getLocalPtyStartupPromise } = createLocalPtyStartupPromises({
      awaitLocalPtyStartup: () => services.localPtyReady
    })
    // Reversible before-quit fence rejects spawn admission without discarding deferred init.
    markHostQuitPending()
    await expect(getLocalPtyStartupPromise(LOCAL_EXECUTION_HOST_ID)).rejects.toBeInstanceOf(
      LocalPtyHostShuttingDownError
    )
    expect(initDaemonPtyProvider).not.toHaveBeenCalled()
    clearHostQuitPending()

    // First demand fails: automatic retries are suppressed, while manual restart recovery remains available.
    expect(await ensureDaemonPtyProviderInitialized()).toBeNull()
    expect(daemonOwnsFreshPersistentPtys()).toBe(false)
    expect(isDeferredDaemonInitPending()).toBe(false)
    expect(await ensureDaemonPtyProviderInitialized()).toBeNull()
    expect(calls).toBe(1)
    expect(canStartDeferredDaemonForManualRestart()).toBe(true)

    expect(await startDeferredDaemonForManualRestart()).toBe(fakeProvider)
    expect(calls).toBe(2)
    expect(getDaemonProvider()).toBe(fakeProvider)
  })

  it('races timeout immediately, fences late installs, and upgrades draining attempts on shutdown-kill', async () => {
    let releaseStuck!: () => void
    const stuck = new Promise<void>((resolve) => {
      releaseStuck = resolve
    })
    let shouldInstallResult: boolean | null = null
    let shouldKillResult: boolean | null = null
    registerDeferredDaemonProviderInitializer(async (ctx) => {
      await stuck
      shouldInstallResult = ctx.shouldInstall()
      shouldKillResult = ctx.shouldKillOnAbort()
    })

    const result = await ensureDeferredDaemonProviderInitialized(() => getDaemonProvider(), {
      timeoutMs: 25
    })
    expect(result).toBeNull()
    expect(isDeferredDaemonInitPending()).toBe(false)

    // Upgrade the still-draining timed-out attempt to shutdown-kill before it unwinds.
    const shutdownPromise = shutdownDaemon()
    releaseStuck()
    await shutdownPromise
    expect(shouldInstallResult).toBe(false)
    expect(shouldKillResult).toBe(true)
  })
})

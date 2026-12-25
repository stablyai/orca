import { afterEach, describe, expect, it, vi } from 'vitest'
import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../../plugins/plugin-service'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import {
  getAppEnvironment,
  hasAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '../../../shared/app-lifecycle/app-environment'
import type * as DisabledPluginReconciliation from './disabled-plugin-reconciliation'
import { hasPluginMarkedHostEntries } from './disabled-plugin-reconciliation'
import type { RuntimeAutomationBatchUpdate } from '../../runtime/integrations/automations/runtime-automation-batch-update'
import type * as IdlePluginInventory from './idle-plugin-inventory'
import { setupMainProcessPlugins } from './lazy-main-process-plugins'
import type { InitializeMainProcessPluginsOptions } from './main-process-plugins'
import {
  createPluginAutoUpdateStartupController,
  createPluginEffectiveEnablementSync
} from './plugin-startup-background-tasks'
import { PluginDiscoveryTracker } from '../../plugins/activation/plugin-refresh-settlement'
import {
  ensurePluginRuntimeForRpc,
  getPluginServiceForRpc,
  setIdlePluginListForRpc,
  setPluginRuntimeLoaderForRpc,
  setPluginServiceForRpc,
  setPluginSystemToggleForRpc
} from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import { PLUGIN_LIST_METHODS } from '../../runtime/rpc/methods/plugins/plugin-list-rpc'
import {
  PLUGIN_METHODS,
  requirePluginServiceReady
} from '../../runtime/rpc/methods/plugins/plugins'
import { handleSetPluginSystemEnabledRpc } from '../../runtime/rpc/methods/plugins/plugin-system-enabled-rpc'
import type { PluginMarketplaceServicesPair } from './lazy-plugin-marketplace-services'
import { watchTeamPluginPolicy } from './team-plugin-policy-reconciliation'
import { eraseRpcMethods, type RpcContext } from '../../runtime/rpc/core'

type TeamCapabilitiesStub = {
  flags?: Record<string, boolean>
  teamPolicy?: { requiredPlugins?: string[] }
} | null

const mocks = vi.hoisted(() => {
  const activeTeamCapabilities: { current: TeamCapabilitiesStub } = { current: null }
  return {
    initializeMainProcessPlugins:
      vi.fn<
        (
          core: DesktopCore,
          store: Store,
          options?: InitializeMainProcessPluginsOptions
        ) => Promise<void>
      >(),
    startDisabledPluginMcpServerReconciliation: vi.fn(),
    teamPolicyListeners: new Set<() => void>(),
    activeTeamCapabilities,
    listIdlePluginsWhileDisabled: vi.fn()
  }
})

vi.mock('./main-process-plugins', () => ({
  initializeMainProcessPlugins: (
    core: DesktopCore,
    store: Store,
    options?: InitializeMainProcessPluginsOptions
  ) => mocks.initializeMainProcessPlugins(core, store, options)
}))

vi.mock('./disabled-plugin-reconciliation', async (actual) => {
  const real = await actual<typeof DisabledPluginReconciliation>()
  return {
    ...real,
    startDisabledPluginMcpServerReconciliation: (...args: unknown[]) =>
      mocks.startDisabledPluginMcpServerReconciliation(...args)
  }
})

vi.mock('./idle-plugin-inventory', async (actual) => {
  const real = await actual<typeof IdlePluginInventory>()
  return {
    ...real,
    listIdlePluginsWhileDisabled: (...args: unknown[]) =>
      mocks.listIdlePluginsWhileDisabled(...args)
  }
})

vi.mock('../../orca-profiles/cloud-auth/active-team-capabilities', () => ({
  getActiveTeamCapabilities: () => mocks.activeTeamCapabilities.current,
  getActiveTeamProfileScope: () => undefined,
  onTeamCapabilitiesInvalidated: (listener: () => void) => {
    mocks.teamPolicyListeners.add(listener)
    return () => {
      mocks.teamPolicyListeners.delete(listener)
    }
  }
}))

function createTestStore(initial: Partial<GlobalSettings> = {}): Store {
  const initialSettings: Partial<GlobalSettings> = {
    pluginSystemEnabled: false,
    devPluginPaths: [],
    ...initial
  }
  let settings = initialSettings
  const listeners = new Set<(updates: Partial<GlobalSettings>) => void>()
  const storeStub = {
    getSettings: () => settings,
    updateSettings: (updates: Partial<GlobalSettings>) => {
      settings = { ...settings, ...updates }
      for (const listener of listeners) {
        listener(updates)
      }
    },
    onSettingsChanged: (listener: (updates: Partial<GlobalSettings>) => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Store test double covers every method lazy plugin startup calls.
  return storeStub as unknown as Store
}

function createTestCore(runtimeOverride?: Record<string, unknown>): DesktopCore {
  const coreStub = {
    runtime: runtimeOverride ?? {
      listAutomationsForScope: () => ({ automations: [] }),
      updateAutomations: vi.fn(async () => [])
    },
    pluginService: null,
    ensurePluginsInitialized: null,
    stopLazyPluginWatchers: null,
    pendingPluginInitialization: null,
    pendingDisabledPluginAutomationPersistence: null,
    onPluginsInitialized: null,
    stopTeamPluginPolicy: null,
    pluginKillListService: null,
    pluginInstallStatsService: null,
    pluginMarketplaceService: null,
    pluginMarketplaceInstaller: null,
    ensurePluginMarketplaceServices: null,
    pluginAutoUpdater: null,
    pluginUpdateReviewNotices: null
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal DesktopCore test double provides every plugin lifecycle slot.
  return coreStub as unknown as DesktopCore
}

function createStubPluginService(overrides: Record<string, unknown> = {}): PluginService {
  const stub = {
    dispose: vi.fn(),
    ...overrides
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stub PluginService provides the exact fields exercised by each test.
  return stub as unknown as PluginService
}

function discoveryService(
  tracker: PluginDiscoveryTracker,
  refresh?: () => Promise<void>
): PluginService {
  return createStubPluginService({
    getLatestEnqueuedScanId: tracker.getLatestEnqueuedScanId,
    getCurrentDiscovery: tracker.getCurrentDiscovery,
    onDiscoveryCompleted: tracker.subscribe,
    refresh
  })
}

function bundledMarketplace(readLock: () => void): PluginMarketplaceServicesPair {
  const services = {
    marketplace: {},
    installer: {
      readInstallLockfile: async () => {
        readLock()
        return {
          plugins: { 'acme.req': { pluginKey: 'acme.req', source: { kind: 'bundled' } } }
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an installed bundled plugin needs only the lockfile read.
  return services as unknown as PluginMarketplaceServicesPair
}

function bindOnStartup(service: PluginService): void {
  mocks.initializeMainProcessPlugins.mockImplementationOnce(async (core) => {
    core.pluginService = service
    setPluginServiceForRpc(service)
  })
}

function createStubAppEnvironment(userDataPath: string, version: string): AppEnvironment {
  const stub = {
    getPath: () => userDataPath,
    getVersion: () => version
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: idle plugin inventory only reads getPath('userData') and getVersion().
  return stub as unknown as AppEnvironment
}

function rpcMethod(name: string) {
  const method = eraseRpcMethods([...PLUGIN_LIST_METHODS, ...PLUGIN_METHODS]).find(
    (entry) => entry.name === name
  )
  if (!method || 'stream' in method) {
    throw new Error(`${name} not found`)
  }
  return method
}

const rpcContext: RpcContext = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: plugin RPC handlers do not read context.runtime.
  runtime: {} as RpcContext['runtime'],
  caller: { kind: 'local-cli' }
}

const previousAppEnv = hasAppEnvironment() ? getAppEnvironment() : null

afterEach(() => {
  vi.clearAllMocks()
  mocks.teamPolicyListeners.clear()
  mocks.activeTeamCapabilities.current = null
  setPluginServiceForRpc(null)
  setPluginRuntimeLoaderForRpc(null)
  setPluginSystemToggleForRpc(null)
  setIdlePluginListForRpc(null)
  if (previousAppEnv) {
    setAppEnvironment(previousAppEnv)
  }
})

describe('disabled plugin host-list detection and automation pause', () => {
  it('detects unicode-escaped plugin keys while skipping non-plugin JSON', () => {
    const escaped =
      '{"servers":[{"name":"srv","command":"echo","pl\\u0075gin":{"key":"a.b","server":"srv","name":"A"}}]}'
    expect(hasPluginMarkedHostEntries(escaped)).toBe(true)
    expect(hasPluginMarkedHostEntries('{"servers":[{"name":"caf\\u00e9","command":"echo"}]}')).toBe(
      false
    )
    expect(hasPluginMarkedHostEntries('{"servers":[{"name":"plain","command":"echo"}]}')).toBe(
      false
    )
    expect(hasPluginMarkedHostEntries('{"broken": "\\u0075"')).toBe(true)
  })

  it('pauses active plugin automations synchronously without gating launch on disk flush', async () => {
    const automation = {
      id: 'auto-1',
      enabled: true,
      createdBy: { kind: 'plugin', pluginKey: 'acme.demo' }
    }
    const flushGate = Promise.withResolvers<void>()
    const core = createTestCore({
      listAutomationsForScope: () => ({ automations: [automation] }),
      updateAutomations: ([entry]: RuntimeAutomationBatchUpdate[]) => {
        Object.assign(automation, entry.updates)
        return flushGate.promise.then(() => [])
      }
    })

    const setup = setupMainProcessPlugins(core, createTestStore())
    expect(automation.enabled).toBe(false)
    await setup
    const persistence = core.pendingDisabledPluginAutomationPersistence
    expect(await Promise.race([persistence, 'pending'])).toBe('pending')
    flushGate.resolve()
    await persistence
    expect(core.pendingDisabledPluginAutomationPersistence).toBeNull()
    core.stopLazyPluginWatchers?.()
  })
})

describe('lazy main-process plugin startup invariants', () => {
  it('reconciles team policy immediately on a cold policy wake', async () => {
    const core = createTestCore()
    const store = createTestStore()
    let immediateWake = false
    mocks.initializeMainProcessPlugins.mockImplementationOnce(async (_core, _store, opts) => {
      immediateWake = Boolean(opts?.consumeTeamPolicyWake?.())
      core.pluginService = createStubPluginService()
    })

    await setupMainProcessPlugins(core, store)
    mocks.activeTeamCapabilities.current = { teamPolicy: { requiredPlugins: ['acme.req'] } }
    for (const listener of mocks.teamPolicyListeners) {
      listener()
    }
    await core.pendingPluginInitialization
    expect(immediateWake).toBe(true)
    core.stopLazyPluginWatchers?.()
  })

  it('latches activatedAtRuntime when settings enable arrives during a cold RPC load', async () => {
    const core = createTestCore()
    const store = createTestStore()
    const initGate = Promise.withResolvers<void>()
    let activatedAtRuntime = false
    mocks.initializeMainProcessPlugins.mockImplementationOnce(async (_core, _store, opts) => {
      await initGate.promise
      activatedAtRuntime = Boolean(opts?.consumeRuntimeActivation?.())
      core.pluginService = createStubPluginService()
    })

    await setupMainProcessPlugins(core, store)
    const coldRpcLoad = ensurePluginRuntimeForRpc()
    store.updateSettings({ pluginSystemEnabled: true }, { notifyListeners: true })
    initGate.resolve()
    await coldRpcLoad
    expect(activatedAtRuntime).toBe(true)
    core.stopLazyPluginWatchers?.()
  })

  it('rolls back cold enable on loader failure (including concurrent enables) and restarts disabled MCP cleanup', async () => {
    const core = createTestCore()
    const store = createTestStore()
    const initGate = Promise.withResolvers<void>()
    mocks.initializeMainProcessPlugins.mockImplementationOnce(async () => {
      await initGate.promise
      throw new Error('protocol register failed')
    })

    await setupMainProcessPlugins(core, store)
    expect(mocks.startDisabledPluginMcpServerReconciliation).toHaveBeenCalledTimes(1)

    const enableA = rpcMethod('plugins.setSystemEnabled').handler({ enabled: true }, rpcContext)
    const enableB = rpcMethod('plugins.setSystemEnabled').handler({ enabled: true }, rpcContext)
    initGate.resolve()
    await expect(enableA).rejects.toThrow('protocol register failed')
    await expect(enableB).rejects.toThrow('protocol register failed')
    expect(store.getSettings().pluginSystemEnabled).toBe(false)
    expect(mocks.startDisabledPluginMcpServerReconciliation).toHaveBeenCalledTimes(2)
    core.stopLazyPluginWatchers?.()
  })

  it('rolls back settings-only cold enable when initial discovery rejects', async () => {
    const core = createTestCore()
    const store = createTestStore()
    const initGate = Promise.withResolvers<void>()
    mocks.initializeMainProcessPlugins.mockImplementationOnce(async (c) => {
      const service = createStubPluginService({
        initialize: () => initGate.promise
      })
      c.pluginService = service
    })

    await setupMainProcessPlugins(core, store)
    store.updateSettings({ pluginSystemEnabled: true }, { notifyListeners: true })
    await core.pendingPluginInitialization
    expect(store.getSettings().pluginSystemEnabled).toBe(true)

    initGate.reject(new Error('discovery failed'))
    await Promise.resolve()
    await Promise.resolve()
    expect(store.getSettings().pluginSystemEnabled).toBe(false)
    core.stopLazyPluginWatchers?.()
  })

  it('joins a second RPC enable after binding while discovery is pending and rolls back on failure', async () => {
    const core = createTestCore()
    const store = createTestStore()
    const initGate = Promise.withResolvers<void>()
    bindOnStartup(
      createStubPluginService({
        initialize: () => initGate.promise,
        getLatestRefresh: () => initGate.promise,
        refresh: async () => {}
      })
    )

    await setupMainProcessPlugins(core, store)
    const firstEnable = rpcMethod('plugins.setSystemEnabled').handler({ enabled: true }, rpcContext)
    await core.pendingPluginInitialization
    // Service is now bound while initial discovery is still pending; second enable joins without invalidating rollback.
    const secondEnable = rpcMethod('plugins.setSystemEnabled').handler(
      { enabled: true },
      rpcContext
    )
    initGate.reject(new Error('discovery failed'))

    await expect(firstEnable).rejects.toThrow('discovery failed')
    await expect(secondEnable).rejects.toThrow('discovery failed')
    expect(store.getSettings().pluginSystemEnabled).toBe(false)
    core.stopLazyPluginWatchers?.()
  })

  it('starts updates only on fresh enabled inventory across manual mode and rapid toggles', () => {
    const core = createTestCore()
    const store = createTestStore({ pluginSystemEnabled: true, pluginUpdatePolicy: 'manual' })
    const tracker = new PluginDiscoveryTracker()
    const service = discoveryService(tracker)
    core.pluginService = service
    const runs: number[] = []
    let running = false
    const isAutoUpdateOn = () => store.getSettings().pluginUpdatePolicy === 'auto'
    const isAutoUpdateWanted = () =>
      store.getSettings().pluginSystemEnabled === true && isAutoUpdateOn()
    const autoUpdateStartup = createPluginAutoUpdateStartupController({
      core,
      pluginService: service,
      delayMs: 60_000,
      isAutoUpdateWanted,
      syncPluginAutoUpdate: (enabled) => {
        running = enabled
        if (running) {
          runs.push(tracker.getCurrentDiscovery()?.scanId ?? 0)
        }
      }
    })
    const enablement = createPluginEffectiveEnablementSync({
      store,
      isPackaged: false,
      requestBundledPluginBootstrap: vi.fn(),
      requestOfficialMarketplaceSeed: vi.fn(),
      refreshKillList: vi.fn(),
      syncKillListPeriodicRefresh: vi.fn(),
      autoUpdateStartup
    })
    const toggle = (pluginSystemEnabled: boolean) => {
      store.updateSettings({ pluginSystemEnabled })
      enablement.sync()
      return tracker.allocateScanId(pluginSystemEnabled)
    }

    tracker.recordCompleted(tracker.allocateScanId(true), true)
    tracker.recordCompleted(toggle(false), false)
    const manualEnable = toggle(true)
    store.updateSettings({ pluginUpdatePolicy: 'auto' })
    enablement.sync(true)
    expect(runs).toEqual([])
    tracker.recordCompleted(manualEnable, true)
    expect(runs).toEqual([3])

    const stale = tracker.allocateScanId(true)
    const disabled = toggle(false)
    expect(running).toBe(false)
    const fresh = toggle(true)
    tracker.recordCompleted(stale, true)
    tracker.recordCompleted(disabled, false)
    expect(runs).toEqual([3])
    tracker.recordCompleted(fresh, true)
    expect(runs).toEqual([3, 6])
    autoUpdateStartup.dispose()
  })

  it('reports a team ban during cold discovery after background rollback', async () => {
    const core = createTestCore()
    const store = createTestStore()
    const init = Promise.withResolvers<void>()
    bindOnStartup(
      createStubPluginService({
        initialize: () => init.promise,
        getLatestRefresh: () => init.promise,
        refresh: async () => {}
      })
    )

    await setupMainProcessPlugins(core, store)
    const rolledBack = Promise.withResolvers<void>()
    store.onSettingsChanged(({ pluginSystemEnabled }) => {
      if (pluginSystemEnabled === false) {
        rolledBack.resolve()
      }
    })
    const enable = handleSetPluginSystemEnabledRpc({
      enabled: true,
      requireServiceReady: async (options) => {
        const service = await requirePluginServiceReady(options)
        await rolledBack.promise
        return service
      },
      listPlugins: async () => []
    })
    await core.pendingPluginInitialization
    mocks.activeTeamCapabilities.current = {
      flags: { [ORCA_CLOUD_TEAM_POLICY_FLAGS.plugins]: false }
    }
    init.resolve()
    await expect(enable).rejects.toThrow(/team policy/i)
    expect(store.getSettings().pluginSystemEnabled).toBe(false)
    core.stopLazyPluginWatchers?.()
  })

  it.each(['cold listing', 'warm refresh', 'warm listing'])(
    'rolls back joined enables when a team ban arrives during %s',
    async (stage) => {
      const core = createTestCore()
      const store = createTestStore()
      const pending = Promise.withResolvers<void>()
      const resume = Promise.withResolvers<void>()
      const pause = async () => {
        pending.resolve()
        await resume.promise
      }
      bindOnStartup(
        createStubPluginService({
          initialize: async () => {},
          refresh: stage === 'warm refresh' ? pause : async () => {}
        })
      )
      await setupMainProcessPlugins(core, store)
      if (stage !== 'cold listing') {
        await ensurePluginRuntimeForRpc()
      }
      const enable = () =>
        handleSetPluginSystemEnabledRpc({
          enabled: true,
          requireServiceReady: requirePluginServiceReady,
          listPlugins: async () => {
            await pause()
            return []
          }
        })
      const first = enable()
      await pending.promise
      const joined = enable()
      mocks.activeTeamCapabilities.current = {
        flags: { [ORCA_CLOUD_TEAM_POLICY_FLAGS.plugins]: false }
      }
      resume.resolve()
      await expect(first).rejects.toThrow(/team policy/i)
      await expect(joined).rejects.toThrow(/team policy/i)
      mocks.activeTeamCapabilities.current = null
      expect(store.getSettings().pluginSystemEnabled).toBe(false)
      core.stopLazyPluginWatchers?.()
    }
  )

  it.each(['cold', 'warm'])(
    'shares a %s enable through discovery and listing despite a later policy failure',
    async (mode) => {
      const core = createTestCore()
      const store = createTestStore()
      const discovery = Promise.withResolvers<void>()
      const listing = Promise.withResolvers<void>()
      const startedListing = Promise.withResolvers<void>()
      const policy = Promise.withResolvers<void>()
      let latest = discovery.promise
      bindOnStartup(
        createStubPluginService({
          initialize: () => discovery.promise,
          getLatestRefresh: () => latest,
          refresh: () => discovery.promise
        })
      )
      await setupMainProcessPlugins(core, store)
      if (mode === 'warm') {
        await ensurePluginRuntimeForRpc()
      }

      const enable = () =>
        handleSetPluginSystemEnabledRpc({
          enabled: true,
          requireServiceReady: requirePluginServiceReady,
          listPlugins: async () => {
            startedListing.resolve()
            await listing.promise
            return []
          }
        })
      const first = enable()
      await core.pendingPluginInitialization
      latest = policy.promise
      const duringDiscovery = enable()
      discovery.resolve()
      await startedListing.promise
      const duringListing = enable()
      policy.reject(new Error('unrelated policy scan failed'))
      await policy.promise.catch(() => {})
      listing.resolve()
      const [result, second, third] = await Promise.all([first, duringDiscovery, duringListing])
      expect(result).toEqual({ enabled: true, plugins: [] })
      expect(second).toBe(result)
      expect(third).toBe(result)
      expect(store.getSettings().pluginSystemEnabled).toBe(true)
      core.stopLazyPluginWatchers?.()
    }
  )

  it.each([
    { timed: false, toggle: false, expected: 3 },
    { timed: true, toggle: false, expected: 3 },
    { timed: false, toggle: true, expected: 5 },
    { timed: true, toggle: true, expected: 5 }
  ])(
    'recovers a failed policy scan only on current inventory (timed retry $timed, off → on $toggle)',
    async ({ timed, toggle, expected }) => {
      const tracker = new PluginDiscoveryTracker()
      const older = tracker.allocateScanId(true)
      const policy = Promise.withResolvers<void>()
      const fresh = Promise.withResolvers<void>()
      const installedFrom = Promise.withResolvers<number>()
      const service = discoveryService(tracker, () =>
        tracker.allocateScanId(true) === 2 ? policy.promise : fresh.promise
      )
      const getServices = async () => {
        const scanId = tracker.getCurrentDiscovery()?.scanId ?? 0
        return bundledMarketplace(() => installedFrom.resolve(scanId))
      }
      mocks.activeTeamCapabilities.current = {
        flags: {},
        teamPolicy: { requiredPlugins: ['acme.req'] }
      }
      const now = vi.spyOn(Date, 'now').mockReturnValue(1_000)
      if (timed) {
        tracker.recordCompleted(older, true)
      }
      const stop = watchTeamPluginPolicy(
        service,
        getServices,
        0,
        createTestStore({ pluginSystemEnabled: true })
      )
      try {
        if (!timed) {
          tracker.recordCompleted(older, true)
        }
        policy.reject(new Error('policy discovery failed'))
        await policy.promise.catch(() => {})
        if (timed) {
          now.mockReturnValue(1_000 + 15 * 60_000)
          for (const listener of mocks.teamPolicyListeners) {
            listener()
          }
        } else {
          void service.refresh()
        }
        expect(tracker.getLatestEnqueuedScanId()).toBe(3)
        if (toggle) {
          tracker.allocateScanId(false)
          tracker.allocateScanId(true)
        }
        tracker.recordCompleted(3, true)
        fresh.resolve()
        await fresh.promise
        if (toggle) {
          tracker.recordCompleted(4, false)
          expect(tracker.getCurrentDiscovery()).toBeNull()
          tracker.recordCompleted(5, true)
        }
        await expect(installedFrom.promise).resolves.toBe(expected)
      } finally {
        stop()
        now.mockRestore()
      }
    }
  )

  it('rejects an old marketplace wait when the original policy returns and its scan fails', async () => {
    const tracker = new PluginDiscoveryTracker()
    const store = createTestStore({ pluginSystemEnabled: true })
    const loading = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    const installedFrom = Promise.withResolvers<number>()
    const service = discoveryService(tracker, async () => {
      const id = tracker.allocateScanId(true)
      if (id === 3) {
        throw new Error('restored policy discovery failed')
      }
      tracker.recordCompleted(id, true)
    })
    const getServices = async () => {
      const scanId = tracker.getCurrentDiscovery()?.scanId ?? 0
      loading.resolve()
      await resume.promise
      return bundledMarketplace(() => installedFrom.resolve(scanId))
    }
    const changePolicy = (key: string) => {
      mocks.activeTeamCapabilities.current = { flags: {}, teamPolicy: { requiredPlugins: [key] } }
      for (const listener of mocks.teamPolicyListeners) {
        listener()
      }
    }
    changePolicy('acme.req')
    const stop = watchTeamPluginPolicy(service, getServices, 0, store)
    try {
      await loading.promise
      changePolicy('acme.other')
      changePolicy('acme.req')
      resume.resolve()
      await service.refresh()
      await expect(installedFrom.promise).resolves.toBe(4)
    } finally {
      stop()
    }
  })

  it('rolls back and reconciles bound service when initial refresh fails after cold enable', async () => {
    const core = createTestCore()
    const store = createTestStore()
    const refresh = vi.fn(async () => {})
    const initFailure = Promise.reject(new Error('discovery failed'))
    void initFailure.catch(() => {})
    bindOnStartup(
      createStubPluginService({
        initialize: () => initFailure,
        getLatestRefresh: () => initFailure,
        refresh
      })
    )

    await setupMainProcessPlugins(core, store)
    await expect(
      rpcMethod('plugins.setSystemEnabled').handler({ enabled: true }, rpcContext)
    ).rejects.toThrow('discovery failed')
    expect(store.getSettings().pluginSystemEnabled).toBe(false)
    expect(refresh).toHaveBeenCalledTimes(1)
    core.stopLazyPluginWatchers?.()
  })

  it('rejects a cold enable superseded by a concurrent disable while cold import is pending', async () => {
    setAppEnvironment(createStubAppEnvironment('/tmp/orca-test-userdata', '1.0.0'))
    const core = createTestCore()
    const store = createTestStore()
    const initGate = Promise.withResolvers<void>()
    mocks.initializeMainProcessPlugins.mockImplementationOnce(async (c, s) => {
      await initGate.promise
      const service = createStubPluginService({
        options: {
          isPluginSystemEnabled: () => s.getSettings().pluginSystemEnabled === true,
          userDataPath: '/tmp/orca-test-userdata',
          hostVersion: '1.0.0',
          getDevPluginPaths: () => [],
          getPluginConsents: () => ({}),
          getDisabledPlugins: () => []
        },
        initialize: async () => {},
        whenReady: async () => {},
        getDiscovered: () => [],
        getLatestRefresh: () => Promise.resolve(),
        refresh: vi.fn(async () => {})
      })
      c.pluginService = service
      setPluginServiceForRpc(service)
    })

    await setupMainProcessPlugins(core, store)
    const enableCall = rpcMethod('plugins.setSystemEnabled').handler({ enabled: true }, rpcContext)
    const disableCall = rpcMethod('plugins.setSystemEnabled').handler(
      { enabled: false },
      rpcContext
    )
    initGate.resolve()

    await expect(enableCall).rejects.toThrow(/state changed/i)
    await expect(disableCall).resolves.toEqual({ enabled: false, plugins: [] })
    expect(store.getSettings().pluginSystemEnabled).toBe(false)
    core.stopLazyPluginWatchers?.()
  })

  it('rejects policy-blocked enables before persisting settings or waking runtime', async () => {
    const core = createTestCore()
    const store = createTestStore()
    mocks.activeTeamCapabilities.current = {
      flags: { [ORCA_CLOUD_TEAM_POLICY_FLAGS.plugins]: false }
    }

    await setupMainProcessPlugins(core, store)
    await expect(
      rpcMethod('plugins.setSystemEnabled').handler({ enabled: true }, rpcContext)
    ).rejects.toThrow(/team policy/i)
    expect(store.getSettings().pluginSystemEnabled).toBe(false)
    expect(mocks.initializeMainProcessPlugins).not.toHaveBeenCalled()
    core.stopLazyPluginWatchers?.()
  })

  it('serves disabled plugins.list via idle inventory and enables cold plugins with one refresh', async () => {
    setAppEnvironment(createStubAppEnvironment('/tmp/orca-test-userdata', '1.0.0'))
    const core = createTestCore()
    const store = createTestStore()
    mocks.listIdlePluginsWhileDisabled.mockResolvedValueOnce([])

    await setupMainProcessPlugins(core, store)
    const listed = await rpcMethod('plugins.list').handler(null, rpcContext)
    expect(listed).toEqual([])
    expect(mocks.initializeMainProcessPlugins).not.toHaveBeenCalled()
    expect(getPluginServiceForRpc()).toBeNull()

    const refresh = vi.fn(async () => {})
    const refreshPromise = Promise.resolve()
    let sawEnabledAtInit = false
    mocks.initializeMainProcessPlugins.mockImplementationOnce(async (c, s) => {
      sawEnabledAtInit = s.getSettings().pluginSystemEnabled === true
      const service = createStubPluginService({
        options: {
          isPluginSystemEnabled: () => true,
          userDataPath: '/tmp/orca-test-userdata',
          hostVersion: '1.0.0',
          getDevPluginPaths: () => [],
          getPluginConsents: () => ({}),
          getDisabledPlugins: () => []
        },
        initialize: () => refreshPromise,
        whenReady: async () => {},
        getDiscovered: () => [],
        getLatestRefresh: () => refreshPromise,
        refresh
      })
      c.pluginService = service
      setPluginServiceForRpc(service)
    })

    const result = await rpcMethod('plugins.setSystemEnabled').handler(
      { enabled: true },
      rpcContext
    )
    expect(sawEnabledAtInit).toBe(true)
    expect(refresh).not.toHaveBeenCalled()
    expect(result).toEqual({ enabled: true, plugins: [] })
    core.stopLazyPluginWatchers?.()
  })
})

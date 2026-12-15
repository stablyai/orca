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
import {
  hasPluginMarkedHostEntries,
  reconcileDisabledPluginAutomations
} from './disabled-plugin-reconciliation'
import type * as IdlePluginInventory from './idle-plugin-inventory'
import { setupMainProcessPlugins } from './lazy-main-process-plugins'
import type { InitializeMainProcessPluginsOptions } from './main-process-plugins'
import { createPluginAutoUpdateStartupController } from './plugin-startup-background-tasks'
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
import { PLUGIN_METHODS } from '../../runtime/rpc/methods/plugins/plugins'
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
    let pausedSynchronously = false
    const flushGate = Promise.withResolvers<void>()
    const core = createTestCore({
      listAutomationsForScope: () => ({
        automations: [
          {
            id: 'auto-1',
            createdBy: { kind: 'plugin', pluginKey: 'acme.demo' }
          }
        ]
      }),
      updateAutomations: vi.fn(() => {
        pausedSynchronously = true
        return flushGate.promise.then(() => [])
      })
    })

    const persistence = reconcileDisabledPluginAutomations(core)
    expect(pausedSynchronously).toBe(true)
    expect(persistence).not.toBeNull()
    flushGate.resolve()
    await persistence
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
    const refresh = vi.fn(async () => {})
    mocks.initializeMainProcessPlugins.mockImplementationOnce(async (c) => {
      const service = createStubPluginService({
        options: {
          isPluginSystemEnabled: () => store.getSettings().pluginSystemEnabled === true,
          userDataPath: '/tmp/orca-test-userdata',
          hostVersion: '1.0.0',
          getDevPluginPaths: () => [],
          getPluginConsents: () => ({}),
          getDisabledPlugins: () => []
        },
        initialize: () => initGate.promise,
        whenReady: async () => {},
        getDiscovered: () => [],
        getLatestRefresh: () => initGate.promise,
        refresh
      })
      c.pluginService = service
      setPluginServiceForRpc(service)
    })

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

  it('waits for matching enabled discovery before starting auto-updater and stops immediately on disable', () => {
    const core = createTestCore()
    const tracker = new PluginDiscoveryTracker()
    const service = createStubPluginService({
      getDiscoveryGeneration: () => tracker.getGeneration(),
      getEnabledDiscoveryGeneration: () => tracker.getEnabledGeneration(),
      onDiscoveryCompleted: (listener: (event: { generation: number; enabled: boolean }) => void) =>
        tracker.subscribe(listener)
    })
    core.pluginService = service
    let wanted = true
    const syncPluginAutoUpdate = vi.fn()
    const controller = createPluginAutoUpdateStartupController({
      core,
      pluginService: service,
      delayMs: 60_000,
      isAutoUpdateWanted: () => wanted,
      syncPluginAutoUpdate
    })

    // Lifting a startup ban before enabled discovery completes must wait instead of running against empty inventory.
    controller.syncAfterEnabledDiscovery(service.getEnabledDiscoveryGeneration())
    expect(syncPluginAutoUpdate).not.toHaveBeenCalled()

    // A disabled discovery does not satisfy the enabled-discovery wait.
    tracker.recordCompleted(false)
    expect(syncPluginAutoUpdate).not.toHaveBeenCalled()

    // Once enabled discovery succeeds, auto-update runs immediately.
    tracker.recordCompleted(true)
    expect(syncPluginAutoUpdate).toHaveBeenCalledTimes(1)

    // Disabling stops updates immediately without waiting for discovery.
    wanted = false
    controller.stopNow()
    expect(syncPluginAutoUpdate).toHaveBeenCalledTimes(2)
    controller.dispose()
  })

  it('rolls back and reconciles bound service when initial refresh fails after cold enable', async () => {
    const core = createTestCore()
    const store = createTestStore()
    const refresh = vi.fn(async () => {})
    mocks.initializeMainProcessPlugins.mockImplementationOnce(async (c) => {
      const initFailure = Promise.reject(new Error('discovery failed'))
      void initFailure.catch(() => {})
      const service = createStubPluginService({
        options: {
          isPluginSystemEnabled: () => store.getSettings().pluginSystemEnabled === true,
          userDataPath: '/tmp/orca-test-userdata',
          hostVersion: '1.0.0',
          getDevPluginPaths: () => [],
          getPluginConsents: () => ({}),
          getDisabledPlugins: () => []
        },
        initialize: () => initFailure,
        whenReady: async () => {},
        getDiscovered: () => [],
        getLatestRefresh: () => initFailure,
        refresh
      })
      c.pluginService = service
      setPluginServiceForRpc(service)
    })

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

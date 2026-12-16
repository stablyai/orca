import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../../plugins/plugin-service'
import {
  getActiveTeamCapabilities,
  onTeamCapabilitiesInvalidated
} from '../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  setPluginInstallServicesForRpc,
  setPluginRuntimeLoaderForRpc,
  setPluginServiceForRpc,
  setPluginViewForRpc
} from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import {
  reconcileDisabledPluginAutomations,
  startDisabledPluginMcpServerReconciliation
} from './disabled-plugin-reconciliation'

function hasTeamPluginPolicy(): boolean {
  const policy = getActiveTeamCapabilities()?.teamPolicy
  return Boolean(
    policy &&
    (policy.requiredPlugins?.length ||
      policy.requiredPluginRules?.length ||
      policy.internalCatalogs?.length)
  )
}

function shouldInitializePluginsAtStartup(store: Store): boolean {
  const settings = store.getSettings()
  return (
    settings.pluginSystemEnabled === true ||
    (Array.isArray(settings.devPluginPaths) && settings.devPluginPaths.length > 0) ||
    hasTeamPluginPolicy()
  )
}

async function disposeAbortedPluginInitialization(core: DesktopCore): Promise<void> {
  setPluginServiceForRpc(null)
  setPluginInstallServicesForRpc(null)
  setPluginViewForRpc(null)
  core.stopTeamPluginPolicy?.()
  core.stopTeamPluginPolicy = null
  core.pluginKillListService?.dispose()
  core.pluginKillListService = null
  core.pluginInstallStatsService = null
  core.pluginMarketplaceService = null
  core.pluginMarketplaceInstaller = null
  core.ensurePluginMarketplaceServices = null
  core.pluginAutoUpdater?.dispose()
  core.pluginAutoUpdater = null
  core.pluginUpdateReviewNotices = null
  const service = core.pluginService
  core.pluginService = null
  await service?.dispose()
}

/**
 * Defers loading the plugin runtime (~425 KB) until plugins are enabled, configured, required by
 * team policy, or requested over IPC/RPC.
 */
export async function setupMainProcessPlugins(core: DesktopCore, store: Store): Promise<void> {
  let disposed = false
  let inFlight: Promise<PluginService | null> | null = null
  let unsubscribeSettings: (() => void) | null = null
  let unsubscribeTeamCapabilities: (() => void) | null = null
  let disabledCleanupAbort = new AbortController()
  let disabledCleanupStarted = false

  const stopWatchers = (): void => {
    unsubscribeSettings?.()
    unsubscribeSettings = null
    unsubscribeTeamCapabilities?.()
    unsubscribeTeamCapabilities = null
  }

  const startDisabledMcpCleanup = (): void => {
    if (disposed || core.pluginService || store.getSettings().pluginSystemEnabled === true) {
      return
    }
    disabledCleanupAbort.abort()
    disabledCleanupAbort = new AbortController()
    disabledCleanupStarted = true
    startDisabledPluginMcpServerReconciliation(
      core,
      store,
      disabledCleanupAbort.signal,
      () => disposed
    )
  }

  const ensureInitialized = (options?: {
    activatedAtRuntime?: boolean
  }): Promise<PluginService | null> => {
    if (disposed) {
      return Promise.resolve(null)
    }
    if (core.pluginService) {
      return Promise.resolve(core.pluginService)
    }
    if (inFlight) {
      return inFlight
    }
    // Cancel any disabled-state MCP cleanup before the real plugin runtime starts syncing.
    disabledCleanupAbort.abort()
    let tracked: Promise<PluginService | null> | null = null
    tracked = (async (): Promise<PluginService | null> => {
      let succeeded = false
      try {
        const { initializeMainProcessPlugins } = await import('./main-process-plugins')
        if (disposed) {
          return null
        }
        await initializeMainProcessPlugins(core, store, {
          ...options,
          isDisposed: () => disposed
        })
        if (disposed) {
          return null
        }
        succeeded = true
        stopWatchers()
        core.onPluginsInitialized?.()
        return core.pluginService
      } finally {
        if (disposed || !succeeded) {
          try {
            await disposeAbortedPluginInitialization(core)
          } finally {
            if (inFlight === tracked) {
              inFlight = null
            }
            if (
              !disposed &&
              disabledCleanupStarted &&
              store.getSettings().pluginSystemEnabled !== true
            ) {
              startDisabledMcpCleanup()
            }
          }
        }
      }
    })()
    inFlight = tracked
    const settled = inFlight.then(
      () => {},
      () => {}
    )
    core.pendingPluginInitialization = settled
    void settled.finally(() => {
      if (core.pendingPluginInitialization === settled) {
        core.pendingPluginInitialization = null
      }
    })
    return inFlight
  }

  core.ensurePluginsInitialized = ensureInitialized
  setPluginRuntimeLoaderForRpc(async () => {
    await ensureInitialized()
  })
  core.stopLazyPluginWatchers = () => {
    disposed = true
    disabledCleanupAbort.abort()
    stopWatchers()
    setPluginRuntimeLoaderForRpc(null)
    core.ensurePluginsInitialized = null
  }

  if (shouldInitializePluginsAtStartup(store)) {
    await ensureInitialized()
    return
  }

  // Subscribe before awaiting automation reconciliation so policy/settings changes during the await are never lost.
  unsubscribeSettings = store.onSettingsChanged((updates) => {
    const enabledNow = updates.pluginSystemEnabled === true
    const devPathsAdded = Array.isArray(updates.devPluginPaths) && updates.devPluginPaths.length > 0
    if (enabledNow || devPathsAdded) {
      void ensureInitialized({ activatedAtRuntime: enabledNow }).catch((error: unknown) =>
        console.warn('[plugins] failed to initialize plugin system on demand:', error)
      )
    }
  })
  unsubscribeTeamCapabilities = onTeamCapabilitiesInvalidated(() => {
    if (hasTeamPluginPolicy()) {
      void ensureInitialized().catch((error: unknown) =>
        console.warn('[plugins] failed to initialize plugin system for team policy:', error)
      )
    }
  })

  // Preserve disabled-state cleanup for automations and MCP servers without loading the plugin runtime.
  await reconcileDisabledPluginAutomations(core)
  if (disposed) {
    return
  }
  if (shouldInitializePluginsAtStartup(store)) {
    await ensureInitialized()
    return
  }
  startDisabledMcpCleanup()
}

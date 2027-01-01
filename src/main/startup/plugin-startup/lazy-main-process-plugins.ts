import type { PluginStartupState } from './plugin-startup-state'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../../plugins/plugin-service'
import type { PluginStartupHost } from './main-process-plugins'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { onTeamCapabilitiesInvalidated } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  setIdlePluginListForRpc,
  setPluginRuntimeLoaderForRpc,
  setPluginSystemToggleForRpc
} from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import {
  disposeAbortedPluginInitialization,
  reconcileDisabledPluginAutomations,
  startDisabledPluginMcpServerReconciliation
} from './disabled-plugin-reconciliation'
import {
  hasActiveTeamPluginPolicy,
  isPluginSystemBlockedByTeamPolicy,
  listIdlePluginsWhileDisabled
} from './idle-plugin-inventory'

function shouldInitializePluginsAtStartup(store: Store): boolean {
  const settings = store.getSettings()
  return (
    settings.pluginSystemEnabled === true ||
    (Array.isArray(settings.devPluginPaths) && settings.devPluginPaths.length > 0) ||
    hasActiveTeamPluginPolicy()
  )
}

/**
 * Defers loading the plugin runtime (~425 KB) until plugins are enabled, configured, required by
 * team policy, or requested over IPC/RPC.
 */
export async function setupMainProcessPlugins(
  core: PluginStartupState,
  store: Store,
  loadPluginStartupHost: () => Promise<{ pluginStartupHost: PluginStartupHost }>
): Promise<void> {
  let disposed = false
  let inFlight: Promise<PluginService | null> | null = null
  let unsubscribeSettings: (() => void) | null = null
  let unsubscribeTeamCapabilities: (() => void) | null = null
  let disabledCleanupAbort = new AbortController()
  let pendingRuntimeActivation = false
  let pendingTeamPolicyWake = false
  let systemToggleRevision = 0
  let lastKnownPluginSystemEnabled = store.getSettings().pluginSystemEnabled === true
  let activeColdEnableRollback: { priorEnabled: boolean; revision: number } | null = null
  // Track every pluginSystemEnabled change (RPC or desktop UI) so concurrent/superseded cold enables share rollback ownership.
  const unsubscribeToggleRevision = store.onSettingsChanged((updates) => {
    if ('pluginSystemEnabled' in updates) {
      const nextEnabled = updates.pluginSystemEnabled === true
      const prevEnabled = lastKnownPluginSystemEnabled
      if (nextEnabled === prevEnabled) {
        return
      }
      lastKnownPluginSystemEnabled = nextEnabled
      systemToggleRevision += 1
      if (!core.pluginService || activeColdEnableRollback) {
        activeColdEnableRollback = nextEnabled
          ? {
              priorEnabled: activeColdEnableRollback
                ? activeColdEnableRollback.priorEnabled
                : prevEnabled,
              revision: systemToggleRevision
            }
          : null
      }
    }
  })

  const stopWatchers = (): void => {
    unsubscribeSettings?.()
    unsubscribeSettings = null
    unsubscribeTeamCapabilities?.()
    unsubscribeTeamCapabilities = null
  }

  const startDisabledMcpCleanup = (): void => {
    if (
      disposed ||
      core.pluginService ||
      inFlight ||
      store.getSettings().pluginSystemEnabled === true
    ) {
      return
    }
    disabledCleanupAbort.abort()
    disabledCleanupAbort = new AbortController()
    startDisabledPluginMcpServerReconciliation(
      core,
      store,
      disabledCleanupAbort.signal,
      () => disposed
    )
  }

  const ensureInitialized = (options?: {
    activatedAtRuntime?: boolean
    reconcileTeamPolicyImmediately?: boolean
  }): Promise<PluginService | null> => {
    if (options?.activatedAtRuntime) {
      pendingRuntimeActivation = true
    }
    if (options?.reconcileTeamPolicyImmediately) {
      pendingTeamPolicyWake = true
    }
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
        const [{ initializeMainProcessPlugins }, { pluginStartupHost }] = await Promise.all([
          import('./main-process-plugins'),
          loadPluginStartupHost()
        ])
        if (disposed) {
          return null
        }
        await initializeMainProcessPlugins(core, store, pluginStartupHost, {
          activatedAtRuntime: options?.activatedAtRuntime,
          reconcileTeamPolicyImmediately: options?.reconcileTeamPolicyImmediately,
          consumeRuntimeActivation: () => {
            const value = pendingRuntimeActivation
            pendingRuntimeActivation = false
            return value
          },
          consumeTeamPolicyWake: () => {
            const value = pendingTeamPolicyWake
            pendingTeamPolicyWake = false
            return value
          },
          isDisposed: () => disposed
        })
        if (disposed) {
          return null
        }
        succeeded = true
        stopWatchers()
        core.onPluginsInitialized?.()
        const boundService = core.pluginService
        const rollbackAtBind = activeColdEnableRollback
        if (rollbackAtBind && !rollbackAtBind.priorEnabled && boundService) {
          // Retain cold-enable rollback ownership until initial discovery settles without delaying startup.
          const initPromise =
            typeof boundService.initialize === 'function'
              ? boundService.initialize()
              : Promise.resolve()
          void initPromise
            .then(() => {
              if (isPluginSystemBlockedByTeamPolicy()) {
                throw new Error('Plugins are disabled by your team policy')
              }
            })
            .catch(() => {
              if (
                !disposed &&
                activeColdEnableRollback === rollbackAtBind &&
                rollbackAtBind.revision === systemToggleRevision &&
                store.getSettings().pluginSystemEnabled === true
              ) {
                activeColdEnableRollback = null
                store.updateSettings({ pluginSystemEnabled: false }, { notifyListeners: true })
              }
            })
            .finally(() => {
              if (activeColdEnableRollback === rollbackAtBind) {
                activeColdEnableRollback = null
              }
            })
        } else {
          activeColdEnableRollback = null
        }
        return boundService
      } finally {
        if (disposed || !succeeded) {
          try {
            await disposeAbortedPluginInitialization(core)
          } finally {
            if (inFlight === tracked) {
              inFlight = null
            }
            const rollback = activeColdEnableRollback
            activeColdEnableRollback = null
            if (
              !disposed &&
              !core.pluginService &&
              rollback &&
              !rollback.priorEnabled &&
              rollback.revision === systemToggleRevision &&
              store.getSettings().pluginSystemEnabled === true
            ) {
              // Roll back a failed cold enable (RPC or settings UI) so next launch stays off and MCP cleanup resumes.
              store.updateSettings({ pluginSystemEnabled: false }, { notifyListeners: true })
            } else if (
              !disposed &&
              !core.pluginService &&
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

  const isPluginRuntimeIdle = (): boolean =>
    !disposed && !core.pluginService && !inFlight && !shouldInitializePluginsAtStartup(store)

  core.ensurePluginsInitialized = ensureInitialized
  setPluginRuntimeLoaderForRpc(async (options) => {
    await ensureInitialized(options)
  })
  setPluginSystemToggleForRpc({
    getEnabled: () => store.getSettings().pluginSystemEnabled === true,
    getColdEnablePriorEnabled: () =>
      activeColdEnableRollback
        ? activeColdEnableRollback.priorEnabled
        : store.getSettings().pluginSystemEnabled === true,
    isColdEnablePending: () => activeColdEnableRollback !== null,
    setEnabled: (pluginSystemEnabled) => {
      store.updateSettings({ pluginSystemEnabled }, { notifyListeners: true })
    },
    getRevision: () => systemToggleRevision
  })
  setIdlePluginListForRpc(async () => {
    if (!isPluginRuntimeIdle()) {
      return null
    }
    const appEnv = getAppEnvironment()
    const entries = await listIdlePluginsWhileDisabled({
      userDataPath: appEnv.getPath('userData'),
      appVersion: appEnv.getVersion(),
      settings: store.getSettings()
    })
    return isPluginRuntimeIdle() ? entries : null
  })
  core.stopLazyPluginWatchers = () => {
    disposed = true
    disabledCleanupAbort.abort()
    stopWatchers()
    unsubscribeToggleRevision()
    setPluginRuntimeLoaderForRpc(null)
    setPluginSystemToggleForRpc(null)
    setIdlePluginListForRpc(null)
    core.ensurePluginsInitialized = null
  }

  if (shouldInitializePluginsAtStartup(store)) {
    await ensureInitialized()
    return
  }

  unsubscribeSettings = store.onSettingsChanged((updates) => {
    if (updates.pluginSystemEnabled === false) {
      pendingRuntimeActivation = false
      if (!core.pluginService && !inFlight) {
        startDisabledMcpCleanup()
      }
      return
    }
    const enabledNow = updates.pluginSystemEnabled === true
    const devPathsAdded = Array.isArray(updates.devPluginPaths) && updates.devPluginPaths.length > 0
    if (enabledNow || devPathsAdded) {
      void ensureInitialized({ activatedAtRuntime: enabledNow }).catch((error: unknown) =>
        console.warn('[plugins] failed to initialize plugin system on demand:', error)
      )
    }
  })
  unsubscribeTeamCapabilities = onTeamCapabilitiesInvalidated(() => {
    if (hasActiveTeamPluginPolicy()) {
      void ensureInitialized({ reconcileTeamPolicyImmediately: true }).catch((error: unknown) =>
        console.warn('[plugins] failed to initialize plugin system for team policy:', error)
      )
    }
  })

  // Pause leftover plugin automations synchronously; track disk persistence separately through shutdown.
  const automationPersistence = reconcileDisabledPluginAutomations(core)
  if (automationPersistence) {
    core.pendingDisabledPluginAutomationPersistence = automationPersistence
    void automationPersistence.finally(() => {
      if (core.pendingDisabledPluginAutomationPersistence === automationPersistence) {
        core.pendingDisabledPluginAutomationPersistence = null
      }
    })
  }
  startDisabledMcpCleanup()
}

import { join } from 'node:path'
import type { Store } from '../../persistence/loading-store/store'
import type { BackendServiceCleanup } from '../../backend/service-composition'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { AgentHookServer } from '../../agent-hooks/server/agent-hook-server'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { pluginHostVersion } from '../../../shared/plugins/installation/plugin-host-version'
import { defaultOrcadAppVersion } from '../updates/orcad-remote-updater-eligibility'
import { PluginService } from '../../plugins/plugin-service'
import { PluginKillListService } from '../../plugins/catalog/plugin-kill-list-service'
import { PluginImageCache } from '../../plugins/media/plugin-image-cache'
import { getPluginsDataDir } from '../../plugins/discovery/plugin-discovery'
import { findTeamPluginBlock } from '../../plugins/installation/plugin-team-install-policy'
import { pluginServiceStoreOptions } from '../../plugins/plugin-service-store-options'
import { bindPluginEditorTypography } from '../../plugins/appearance/plugin-editor-typography'
import {
  bindPluginRuntime,
  createPluginAgentStatusForwarder,
  watchPluginWorkspaceContext
} from '../../plugins/runtime/plugin-runtime-binding'
import { projectPluginAgentStatusChangedPayload } from '../../plugins/events/plugin-agent-status-event'
import { emitPluginWorktreeLifecycle } from '../../plugins/events/plugin-worktree-lifecycle-event'
import {
  currentWorkerEntryLayout,
  resolveWorkerThreadEntryPath
} from '../../worker-threads/worker-thread-entry-path'
import {
  createLazyPluginMarketplaceServicesLoader,
  createPluginCatalogSeedRequester,
  type PluginMarketplaceServicesHost
} from '../../startup/plugin-startup/lazy-plugin-marketplace-services'
import { bindPluginRpcServices } from '../../startup/plugin-startup/main-process-plugin-rpc'
import { watchTeamPluginPolicy } from '../../startup/plugin-startup/team-plugin-policy-reconciliation'

// Like desktop: catalog fetches and team policy must not compete with startup.
const PLUGIN_MARKETPLACE_STARTUP_DELAY_MS = 15_000

/** Plugins on headless `orca serve`: desktop's hooks, events and RPC, minus windows and panels. */
export async function startOrcadPluginHost(input: {
  runtime: OrcaRuntimeService
  store: Store
  agentHookServer: AgentHookServer
  userDataPath: string
  registerCleanup: (cleanup: BackendServiceCleanup) => void
}): Promise<PluginService> {
  const { runtime, store, agentHookServer, userDataPath, registerCleanup } = input
  const app = getAppEnvironment()
  // The shipped app's version, as desktop checks it; app.getVersion() is the server slot's.
  const hostVersion = pluginHostVersion(defaultOrcadAppVersion())
  const pluginsDataDir = getPluginsDataDir(userDataPath)
  const pluginSystemEnabled = (): boolean => store.getSettings().pluginSystemEnabled === true
  const host: PluginMarketplaceServicesHost = {
    pluginService: null,
    pluginKillListService: new PluginKillListService({ pluginsDataDir }),
    pluginMarketplaceService: null,
    pluginMarketplaceInstaller: null,
    ensurePluginMarketplaceServices: null
  }
  const killList = host.pluginKillListService!
  // As on desktop, cached revocations load before any discovery path (startup, settings, policy).
  await killList
    .initialize()
    .catch((error) => console.warn('[plugins] failed to load plugin safety list:', error))
  const getPluginBlock = (key: string) => killList.find(key) ?? findTeamPluginBlock(key)
  const ensureMarketplaceServices = createLazyPluginMarketplaceServicesLoader({
    core: host,
    store,
    pluginsDataDir,
    userDataPath,
    hostVersion,
    imageCache: new PluginImageCache(join(pluginsDataDir, 'image-cache')),
    getPluginBlock
  })
  host.ensurePluginMarketplaceServices = ensureMarketplaceServices
  const requestCatalogSeed = createPluginCatalogSeedRequester(store, ensureMarketplaceServices)
  let pluginService: PluginService | null = null
  pluginService = new PluginService({
    userDataPath,
    hostVersion,
    ...pluginServiceStoreOptions(store),
    getPluginKillListEntry: getPluginBlock,
    // Plain Node forks the worker host from beside this bundle, like orcad's other workers.
    hostEntryPath: resolveWorkerThreadEntryPath(
      currentWorkerEntryLayout(__dirname),
      'plugin-host-entry.js'
    ),
    editorTypography: bindPluginEditorTypography(store, () => pluginService)
  })
  const service = pluginService
  host.pluginService = service

  killList.onChanged(() => {
    void service
      .reconcileActivationState()
      .catch((error) =>
        console.warn('[plugins] failed to apply plugin safety-list refresh:', error)
      )
  })
  const syncKillList = (enabled: boolean): void => {
    // Packaged only, as on desktop: dev and e2e runs must not reach the network unasked.
    if (!app.isPackaged()) {
      return
    }
    if (enabled) {
      void killList
        .refresh()
        .catch((error) =>
          console.warn('[plugins] failed to refresh plugin safety list; using cached state:', error)
        )
    }
    killList.syncPeriodicRefresh(enabled)
  }
  const stopSettings = store.onSettingsChanged((updates) => {
    if (updates.pluginSystemEnabled !== undefined) {
      syncKillList(updates.pluginSystemEnabled === true)
    }
    if (updates.pluginSystemEnabled === true) {
      requestCatalogSeed()
    }
    if ('pluginSystemEnabled' in updates || 'devPluginPaths' in updates) {
      void service.refresh().catch((error) => {
        console.warn('[plugins] failed to apply plugin settings change:', error)
      })
    }
  })

  const delegate = bindPluginRuntime(service, runtime, agentHookServer)
  bindPluginRpcServices(store, service, ensureMarketplaceServices)
  const forwardAgentStatus = createPluginAgentStatusForwarder(delegate, service)
  const stopAgentStatus = agentHookServer.subscribeEnrichedStatus((enriched) =>
    forwardAgentStatus(
      () => projectPluginAgentStatusChangedPayload(enriched, store),
      enriched.terminalHandle
    )
  )
  const stopWorkspaceContext = watchPluginWorkspaceContext({
    delegate,
    events: service,
    onSessionWritten: (listener) => store.onWorkspaceSessionWritten(listener),
    onStateWritten: (listener) => store.onStateWritten(listener)
  })
  const stopWorktreeLifecycle = runtime.onWorktreeLifecycle((event) =>
    emitPluginWorktreeLifecycle(service, event)
  )

  // Hook dispatch reads discovery's result, so the host is not ready (and no launch starts) before it.
  await service
    .initialize()
    .catch((error) => console.warn('[plugins] failed to initialize plugin service:', error))
  syncKillList(pluginSystemEnabled())
  // No windows to notify of required-plugin failures; `orca plugin list` reads them.
  const stopTeamPolicy = watchTeamPluginPolicy(
    service,
    ensureMarketplaceServices,
    PLUGIN_MARKETPLACE_STARTUP_DELAY_MS,
    store,
    () => {}
  )

  const catalogSeedTimer = setTimeout(requestCatalogSeed, PLUGIN_MARKETPLACE_STARTUP_DELAY_MS)
  catalogSeedTimer.unref?.()

  registerCleanup(async () => {
    clearTimeout(catalogSeedTimer)
    stopTeamPolicy()
    stopSettings()
    stopAgentStatus()
    stopWorkspaceContext()
    stopWorktreeLifecycle()
    killList.dispose()
    await service.dispose()
  })
  return service
}

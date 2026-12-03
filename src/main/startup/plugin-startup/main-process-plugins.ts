import { join } from 'node:path'
import { PluginImageCache } from '../../plugins/media/plugin-image-cache'
import type { CatalogImageLoader } from '../../plugins/catalog/plugin-catalog-image-on-demand'
import { PLUGIN_IMAGE_SCHEME } from '../../../shared/plugins/images/plugin-image-url'
import { getPluginDesktopFrameServices } from '../../plugins/panels/desktop-actions/plugin-frame-desktop-services'
import { pluginHostVersion } from '../../../shared/plugins/installation/plugin-host-version'
import { app, BrowserWindow, net, protocol } from 'electron'
import { performance } from 'node:perf_hooks'
import { PluginService } from '../../plugins/plugin-service'
import { PluginKillListService } from '../../plugins/catalog/plugin-kill-list-service'
import { PluginInstallStatsService } from '../../plugins/catalog/plugin-install-stats-service'
import { getCatalogManagingTeams } from '../../plugins/catalog/plugin-marketplace-team-policy'
import { createLazyPluginMarketplaceServicesLoader } from './lazy-plugin-marketplace-services'
import { LazyPluginAutoUpdater } from './lazy-plugin-auto-updater'
import { isPluginAutoUpdateOn } from '../../../shared/plugins/catalog/plugin-update-policy'
import { getPluginsDataDir } from '../../plugins/discovery/plugin-discovery'
import { bundledPluginRootForApp } from '../../plugins/bootstrap/plugin-bundled-bootstrap'
import { resolvePluginHostEntryPath } from '../../plugins/workers/parent-process/plugin-host-process'
import { createLazyBundledPluginBootstrapRequester } from './lazy-bundled-plugin-bootstrap'
import { bindPluginRpcServices } from './main-process-plugin-rpc'
import { bindPluginDesktopViews } from '../../plugins/view/plugin-view-desktop-binding'
import {
  normalizePluginConsents,
  normalizePluginIdList
} from '../../../shared/plugins/approval/plugin-consent-state'
import { projectPluginAgentStatusChangedPayload } from '../../plugins/events/plugin-agent-status-event'
import { logStartupMilestone } from '../diagnostics/startup-diagnostics'
import { agentHookServer } from '../../agent-hooks/server/agent-hook-server'
import {
  bindPluginRuntime,
  createPluginAgentStatusForwarder,
  watchPluginWorkspaceContext
} from '../../plugins/runtime/plugin-runtime-binding'
import { createPluginGitHostRelay } from '../../plugins/runtime/plugin-git-host-relay'
import { watchPluginGitChanged } from '../../plugins/runtime/plugin-git-changed-forwarder'
import { callRuntimeEnvironment } from '../../ipc/runtime-environments/requests/runtime-environment-transport-routing'
import { getRuntimeEnvironmentRegistryRoot } from '../../ipc/runtime-environments/catalog/runtime-environment-registry-root'
import { DEFAULT_RPC_DISPATCH_CONFIG } from '../../runtime/rpc/methods/eager-rpc-method-registry'
import { pluginGitChangedWorkspaceId } from '../../plugins/events/plugin-git-changed-workspace-id'
import { toRuntimeExecutionHostId } from '../../../shared/execution-host/execution-host'
import { emitPluginWorktreeLifecycle } from '../pty-startup/main-process-pty-startup'
import { mainProcessState as state } from '../main-process-state'
import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { Store } from '../../persistence/loading-store/store'
import { isWorkspaceBoardAvailable } from '../../../shared/settings/workspace-board-availability'
import { PluginStatusBarState } from '../../plugins/status-bar/plugin-status-bar-state'
import { createDesktopPluginAppearance } from '../../plugins/appearance/desktop-plugin-appearance'
import { bindPluginEditorTypography } from '../../plugins/appearance/plugin-editor-typography'
import { bindDesktopPluginNotices } from './desktop-plugin-notices'
import { getActiveTeamCapabilities } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/orca-profiles/orca-cloud-team-policy'
import { watchTeamPluginPolicy } from './team-plugin-policy-reconciliation'
import {
  findTeamPluginBlock,
  getRequiredTeamPlugins
} from '../../plugins/installation/plugin-team-install-policy'

const PLUGIN_AUTO_UPDATE_STARTUP_DELAY_MS = 60_000
// Why: the official catalog fetch must not compete with first paint; opening the marketplace seeds sooner.
const PLUGIN_MARKETPLACE_SEED_STARTUP_DELAY_MS = 15_000

export async function initializeMainProcessPlugins(core: DesktopCore, store: Store): Promise<void> {
  const { keybindings, runtime } = core
  if (!keybindings || !runtime) {
    throw new Error('Keybindings and runtime must be initialized before plugins')
  }
  const pluginSystemStartupStartedAt = performance.now()
  const pluginsDataDir = getPluginsDataDir(app.getPath('userData'))
  core.pluginKillListService = new PluginKillListService({ pluginsDataDir })
  await core.pluginKillListService.initialize()
  const getPluginBlock = (key: string) =>
    core.pluginKillListService?.find(key) ?? findTeamPluginBlock(key)
  core.pluginInstallStatsService = new PluginInstallStatsService({
    pluginsDataDir,
    // Why packaged only (like the safety list): dev and e2e runs must not reach the network unasked.
    isFetchAllowed: () =>
      store.getSettings().pluginSystemEnabled === true &&
      (app.isPackaged || process.env.ORCA_PLUGIN_INSTALL_STATS === '1')
  })
  core.pluginInstallStatsService.onChanged(() => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send('plugins:installCountsChanged')
      }
    }
  })
  const pluginImageCache = new PluginImageCache(join(pluginsDataDir, 'image-cache'))
  const ensureMarketplaceServices = createLazyPluginMarketplaceServicesLoader({
    core,
    store,
    pluginsDataDir,
    userDataPath: app.getPath('userData'),
    hostVersion: pluginHostVersion(app.getVersion()),
    imageCache: pluginImageCache,
    getPluginBlock
  })
  core.ensurePluginMarketplaceServices = ensureMarketplaceServices
  const requestOfficialMarketplaceSeed = (): void => {
    if (
      store.getSettings().pluginSystemEnabled !== true ||
      core.ensurePluginMarketplaceServices !== ensureMarketplaceServices
    ) {
      return
    }
    void ensureMarketplaceServices()
      .then(({ marketplace }) => {
        if (core.ensurePluginMarketplaceServices !== ensureMarketplaceServices) {
          return
        }
        void marketplace
          .seedOfficialSource()
          .catch((error) =>
            console.warn('[plugins] failed to configure the official marketplace:', error)
          )
        void marketplace
          .seedCommunitySource()
          .catch((error) =>
            console.warn('[plugins] failed to add the community marketplace:', error)
          )
      })
      .catch((error) =>
        console.warn('[plugins] failed to load plugin marketplace services:', error)
      )
  }
  const bundledPluginRoot = bundledPluginRootForApp(app)
  core.pluginService = new PluginService({
    userDataPath: app.getPath('userData'),
    hostVersion: pluginHostVersion(app.getVersion()),
    // Feature flag: with the setting off, discovery returns nothing and no
    // plugin code path runs at all.
    isPluginSystemEnabled: () =>
      store.getSettings().pluginSystemEnabled === true &&
      getActiveTeamCapabilities()?.flags[ORCA_CLOUD_TEAM_POLICY_FLAGS.plugins] !== false,
    getDisabledPlugins: () => normalizePluginIdList(store.getSettings().disabledPlugins),
    getRequiredPlugins: getRequiredTeamPlugins,
    getCatalogManagingTeams: (source) =>
      getCatalogManagingTeams(source, getActiveTeamCapabilities()),
    getPluginConsents: () => normalizePluginConsents(store.getSettings().pluginConsents),
    getDevPluginPaths: () => normalizePluginIdList(store.getSettings().devPluginPaths),
    getKeybindings: () => core.keybindings?.getOverrides() ?? {},
    getFloatingWorkspaceShortcutsActive: () =>
      core.keybindings?.committedFloatingWorkspaceShortcutsActive() === true,
    getWorkspaceBoardAvailable: () => isWorkspaceBoardAvailable(store.getSettings()),
    getPluginKillListEntry: getPluginBlock,
    hostEntryPath: resolvePluginHostEntryPath(app.getAppPath(), app.isPackaged),
    getDesktopFrameServices: getPluginDesktopFrameServices,
    statusBar: new PluginStatusBarState(),
    appearance: createDesktopPluginAppearance(store, () => core.pluginService),
    editorTypography: bindPluginEditorTypography(store, () => core.pluginService),
    bundledPluginRoot
  })
  const pluginService = core.pluginService
  core.stopTeamPluginPolicy?.()
  core.stopTeamPluginPolicy = watchTeamPluginPolicy(
    pluginService,
    ensureMarketplaceServices,
    PLUGIN_MARKETPLACE_SEED_STARTUP_DELAY_MS,
    store
  )
  const pluginAutoUpdater = new LazyPluginAutoUpdater({
    core,
    store,
    pluginService,
    pluginsDataDir,
    getPluginBlock
  })
  core.pluginAutoUpdater = pluginAutoUpdater
  core.pluginUpdateReviewNotices = { take: () => pluginAutoUpdater.takeReviewNotices() }
  // Why packaged only (like the safety list): dev and e2e runs must not update fixtures unasked.
  const autoUpdateScheduled = app.isPackaged || process.env.ORCA_PLUGIN_AUTO_UPDATE === '1'
  const syncPluginAutoUpdate = (runNow: boolean): void => {
    if (!autoUpdateScheduled) {
      return
    }
    const enabled =
      store.getSettings().pluginSystemEnabled === true && isPluginAutoUpdateOn(store.getSettings())
    pluginAutoUpdater.sync(enabled, runNow)
  }
  let pluginImageHandler: ((request: Request) => Promise<Response>) | null = null
  let catalogImages: CatalogImageLoader | null = null
  protocol.handle(PLUGIN_IMAGE_SCHEME, async (request) => {
    if (!pluginImageHandler) {
      const { createPluginImageRequestHandler } =
        await import('../../plugins/media/plugin-image-protocol')
      pluginImageHandler = createPluginImageRequestHandler({
        cache: pluginImageCache,
        loadCatalogImage: async (sha256) => {
          // Why only a loaded service: catalog images are shown by the marketplace, which loads it.
          const marketplace = core.pluginMarketplaceService
          if (!marketplace) {
            return null
          }
          const { CatalogImageLoader } =
            await import('../../plugins/catalog/plugin-catalog-image-on-demand')
          // Why after the import: concurrent first misses must share one loader and its queues.
          catalogImages ??= new CatalogImageLoader(pluginImageCache)
          return catalogImages.loadListed(await marketplace.listCachedSnapshots(), sha256)
        },
        findValidPlugin: (pluginKey) => core.pluginService?.findValidPlugin(pluginKey) ?? null,
        findApprovedPlugin: (pluginKey) =>
          core.pluginService?.findApprovedPlugin(pluginKey, true) ?? null
      })
    }
    return pluginImageHandler(request)
  })
  const requestBundledPluginBootstrap = createLazyBundledPluginBootstrapRequester(
    core,
    store,
    pluginService,
    bundledPluginRoot
  )
  core.pluginKillListService.onChanged(() => {
    void core.pluginService
      ?.reconcileActivationState()
      .catch((error) =>
        console.warn('[plugins] failed to apply plugin safety-list refresh:', error)
      )
  })
  store.onSettingsChanged((updates) => {
    if (updates.pluginSystemEnabled === true) {
      requestBundledPluginBootstrap()
      requestOfficialMarketplaceSeed()
    }
    if (app.isPackaged && updates.pluginSystemEnabled === true) {
      void core.pluginKillListService
        ?.refresh()
        .catch((error) =>
          console.warn('[plugins] failed to refresh plugin safety list; using cached state:', error)
        )
    }
    if (app.isPackaged && updates.pluginSystemEnabled !== undefined) {
      core.pluginKillListService?.syncPeriodicRefresh(updates.pluginSystemEnabled === true)
    }
    if (updates.pluginSystemEnabled !== undefined || updates.pluginUpdatePolicy !== undefined) {
      syncPluginAutoUpdate(true)
    }
    if ('pluginSystemEnabled' in updates || 'devPluginPaths' in updates) {
      // Main owns lifecycle refresh even when a caller crashes before its follow-up refresh.
      void pluginService.refresh().catch((error) => {
        console.warn('[plugins] failed to apply plugin settings change:', error)
      })
    }
  })
  // Bound here, not in the IPC handlers: a headless serve never opens a window to register them.
  const pluginDelegate = bindPluginRuntime(
    pluginService,
    runtime,
    agentHookServer,
    DEFAULT_RPC_DISPATCH_CONFIG,
    undefined,
    createPluginGitHostRelay({
      userDataPath: getRuntimeEnvironmentRegistryRoot(),
      // A plugin call can arrive before any workspace context read, so a miss refreshes once.
      // The relay's own dependency type still names the raw id alone; it takes the resolution
      // struct, revision included, once that module is rebuilt for it.
      resolvePairedWorktreeId: async (environmentId, instanceId) =>
        (
          await runtime.pairedWorktreeIdResolved(
            toRuntimeExecutionHostId(environmentId),
            instanceId
          )
        )?.worktreeId ?? null,
      callRuntimeEnvironment
    })
  )
  bindPluginRpcServices(store, pluginService, ensureMarketplaceServices)
  bindPluginDesktopViews(state.isServeMode, pluginService, () => state.mainWindow)
  // Initialization discovers manifests only; workers/panel reads wait for explicit triggers.
  void core.pluginService
    .initialize()
    .then(() => {
      logStartupMilestone('plugin-system-initialized', {
        durationMs: Number((performance.now() - pluginSystemStartupStartedAt).toFixed(2)),
        installedPlugins: core.pluginService?.getDiscovered().length ?? 0
      })
      // Why delayed: catalog fetches and git checkouts must not compete with startup.
      setTimeout(() => syncPluginAutoUpdate(true), PLUGIN_AUTO_UPDATE_STARTUP_DELAY_MS).unref?.()
    })
    .catch((error) => console.warn('[plugins] failed to initialize plugin service:', error))
  if (app.isPackaged && store.getSettings().pluginSystemEnabled === true) {
    void core.pluginKillListService
      .refresh()
      .catch((error) =>
        console.warn('[plugins] failed to refresh plugin safety list; using cached state:', error)
      )
    core.pluginKillListService.syncPeriodicRefresh(true)
  }
  bindDesktopPluginNotices(pluginService, store)
  requestBundledPluginBootstrap()
  setTimeout(() => {
    if (net.isOnline()) {
      requestOfficialMarketplaceSeed()
    }
  }, PLUGIN_MARKETPLACE_SEED_STARTUP_DELAY_MS).unref?.()
  // Filter hook/worktree events server-side by each plugin subscription.
  const forwardAgentStatus = createPluginAgentStatusForwarder(pluginDelegate, pluginService)
  agentHookServer.subscribeEnrichedStatus((enriched) => {
    forwardAgentStatus(
      () => projectPluginAgentStatusChangedPayload(enriched, store),
      enriched.terminalHandle
    )
  })
  watchPluginWorkspaceContext({
    delegate: pluginDelegate,
    events: pluginService,
    onSessionWritten: (listener) => store.onWorkspaceSessionWritten(listener),
    onStateWritten: (listener) => store.onStateWritten(listener)
  })
  // A local watcher's moves and a paired server's own `gitStatusChanged` reach this process the
  // same way, so one forwarder covers local and remote workspaces (REQ-009).
  watchPluginGitChanged({
    runtime,
    events: pluginService,
    resolveWorkspaceId: (worktreeId) => pluginGitChangedWorkspaceId(store, worktreeId),
    // A move the watcher could not attribute still names every checkout the catalog listed.
    resolveRepoWorktreeIds: (repoId) => runtime.repoWorktreeIds(repoId)
  })
  runtime.onWorktreeLifecycle(emitPluginWorktreeLifecycle)
}

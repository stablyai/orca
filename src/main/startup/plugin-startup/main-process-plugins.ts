import { join } from 'node:path'
import { PluginImageCache } from '../../plugins/media/plugin-image-cache'
import { getPluginDesktopFrameServices } from '../../plugins/panels/desktop-actions/plugin-frame-desktop-services'
import { pluginHostVersion } from '../../../shared/plugins/installation/plugin-host-version'
import { app } from 'electron'
import { performance } from 'node:perf_hooks'
import { PluginService } from '../../plugins/plugin-service'
import { getCatalogManagingTeams } from '../../plugins/catalog/plugin-marketplace-team-policy'
import { createLazyPluginMarketplaceServicesLoader } from './lazy-plugin-marketplace-services'
import { LazyPluginAutoUpdater } from './lazy-plugin-auto-updater'
import { isPluginAutoUpdateOn } from '../../../shared/plugins/catalog/plugin-update-policy'
import { getPluginsDataDir } from '../../plugins/discovery/plugin-discovery'
import { bundledPluginRootForApp } from '../../plugins/bootstrap/plugin-bundled-bootstrap'
import { resolvePluginHostEntryPath } from '../../plugins/workers/parent-process/plugin-host-process'
import { createLazyBundledPluginBootstrapRequester } from './lazy-bundled-plugin-bootstrap'
import {
  bindMainProcessPluginRuntimeAndEvents,
  registerPluginImageProtocol
} from './register-plugin-image-protocol'
import {
  normalizePluginConsents,
  normalizePluginIdList
} from '../../../shared/plugins/approval/plugin-consent-state'
import { logStartupMilestone } from '../diagnostics/startup-diagnostics'
import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { Store } from '../../persistence/loading-store/store'
import { isWorkspaceBoardAvailable } from '../../../shared/settings/workspace-board-availability'
import { PluginStatusBarState } from '../../plugins/status-bar/plugin-status-bar-state'
import { createDesktopPluginAppearance } from '../../plugins/appearance/desktop-plugin-appearance'
import { bindPluginEditorTypography } from '../../plugins/appearance/plugin-editor-typography'
import { getActiveTeamCapabilities } from '../../topo-profiles/cloud-auth/active-team-capabilities'
import { TOPO_CLOUD_TEAM_POLICY_FLAGS } from '../../../shared/topo-profiles/topo-cloud-team-policy'
import { watchTeamPluginPolicy } from './team-plugin-policy-reconciliation'
import {
  findTeamPluginBlock,
  getRequiredTeamPlugins
} from '../../plugins/installation/plugin-team-install-policy'
import { isPluginSystemEffectivelyEnabled } from './idle-plugin-inventory'

const PLUGIN_AUTO_UPDATE_STARTUP_DELAY_MS = 60_000
// Why: team catalog work must not compete with first paint.
const PLUGIN_MARKETPLACE_STARTUP_DELAY_MS = 15_000

export type InitializeMainProcessPluginsOptions = {
  activatedAtRuntime?: boolean
  reconcileTeamPolicyImmediately?: boolean
  consumeRuntimeActivation?: () => boolean
  consumeTeamPolicyWake?: () => boolean
  isDisposed?: () => boolean
}

export async function initializeMainProcessPlugins(
  core: DesktopCore,
  store: Store,
  options?: InitializeMainProcessPluginsOptions
): Promise<void> {
  const { keybindings, runtime } = core
  if (!keybindings || !runtime) {
    throw new Error('Keybindings and runtime must be initialized before plugins')
  }
  const pluginSystemStartupStartedAt = performance.now()
  const pluginsDataDir = getPluginsDataDir(app.getPath('userData'))
  const getPluginBlock = findTeamPluginBlock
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
  const purgeLegacyOrcaCatalogs = (): void => {
    if (store.getSettings().pluginSystemEnabled !== true) {
      return
    }
    void ensureMarketplaceServices()
      .then(({ marketplace }) => marketplace.purgeLegacyOrcaSources())
      .catch((error) => console.warn('[plugins] failed to remove legacy Orca catalogs:', error))
  }
  const bundledPluginRoot = bundledPluginRootForApp(app)
  core.pluginService = new PluginService({
    userDataPath: app.getPath('userData'),
    hostVersion: pluginHostVersion(app.getVersion()),
    // Feature flag: with the setting off, discovery returns nothing and no
    // plugin code path runs at all.
    isPluginSystemEnabled: () =>
      store.getSettings().pluginSystemEnabled === true &&
      getActiveTeamCapabilities()?.flags[TOPO_CLOUD_TEAM_POLICY_FLAGS.plugins] !== false,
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
    PLUGIN_MARKETPLACE_STARTUP_DELAY_MS,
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
  const autoUpdateScheduled = app.isPackaged || process.env.TOPO_PLUGIN_AUTO_UPDATE === '1'
  const syncPluginAutoUpdate = (): void => {
    if (!autoUpdateScheduled) {
      return
    }
    const settings = store.getSettings()
    pluginAutoUpdater.sync(
      isPluginSystemEffectivelyEnabled(settings) && isPluginAutoUpdateOn(settings)
    )
  }
  if (options?.isDisposed?.()) {
    return
  }
  registerPluginImageProtocol(core, pluginImageCache)
  const requestBundledPluginBootstrap = createLazyBundledPluginBootstrapRequester(
    core,
    store,
    pluginService,
    bundledPluginRoot
  )
  store.onSettingsChanged((updates) => {
    if (updates.pluginSystemEnabled === true) {
      requestBundledPluginBootstrap()
      purgeLegacyOrcaCatalogs()
    }
    if (updates.pluginSystemEnabled !== undefined || updates.pluginUpdatePolicy !== undefined) {
      syncPluginAutoUpdate()
    }
    if ('pluginSystemEnabled' in updates || 'devPluginPaths' in updates) {
      // Main owns lifecycle refresh even when a caller crashes before its follow-up refresh.
      void pluginService.refresh().catch((error) => {
        console.warn('[plugins] failed to apply plugin settings change:', error)
      })
    }
  })
  // Bound here, not in the IPC handlers: a headless serve never opens a window to register them.
  bindMainProcessPluginRuntimeAndEvents({
    pluginService,
    runtime,
    store,
    ensureMarketplaceServices,
    registerRollback: () => {}
  })
  // Initialization discovers manifests only; workers/panel reads wait for explicit triggers.
  void core.pluginService
    .initialize()
    .then(() => {
      logStartupMilestone('plugin-system-initialized', {
        durationMs: Number((performance.now() - pluginSystemStartupStartedAt).toFixed(2)),
        installedPlugins: core.pluginService?.getDiscovered().length ?? 0
      })
      // Why delayed: catalog fetches and git checkouts must not compete with startup.
      setTimeout(() => syncPluginAutoUpdate(), PLUGIN_AUTO_UPDATE_STARTUP_DELAY_MS).unref?.()
    })
    .catch((error) => console.warn('[plugins] failed to initialize plugin service:', error))
  requestBundledPluginBootstrap()
  setTimeout(purgeLegacyOrcaCatalogs, PLUGIN_MARKETPLACE_STARTUP_DELAY_MS).unref?.()
}

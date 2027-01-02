import { isUsablePluginLanguagePack } from '#shared/plugins/languages/plugin-language-pack-usability'
import { pluginFrameContentRevision } from '../../plugins/development/plugin-dev-revision'
import { join } from 'node:path'
import { PluginImageCache } from '../../plugins/media/plugin-image-cache'
import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'
import type { PluginServiceOptions } from '../../plugins/plugin-service-options'
import { performance } from 'node:perf_hooks'
import { PluginService } from '../../plugins/plugin-service'
import {
  fetchPluginKillList,
  PluginKillListService
} from '../../plugins/catalog/plugin-kill-list-service'
import {
  fetchPluginInstallStats,
  PluginInstallStatsService
} from '../../plugins/catalog/plugin-install-stats-service'
import { getCatalogManagingTeams } from '../../plugins/catalog/plugin-marketplace-team-policy'
import { createLazyPluginMarketplaceServicesLoader } from './lazy-plugin-marketplace-services'
import { LazyPluginAutoUpdater } from './lazy-plugin-auto-updater'
import { isPluginAutoUpdateOn } from '../../../shared/plugins/catalog/plugin-update-policy'
import { resolvePluginHostEntryPath } from '../../plugins/workers/parent-process/plugin-host-process'
import { getPluginsDataDir } from '../../plugins/discovery/plugin-discovery'
import { createLazyBundledPluginBootstrapRequester } from './lazy-bundled-plugin-bootstrap'
import {
  bindMainProcessPluginRuntimeAndEvents,
  type BindPluginRuntimeInput
} from './bind-plugin-runtime-events'
import { createLazyPluginImageHandler } from './lazy-plugin-image-handler'
import {
  normalizePluginConsents,
  normalizePluginIdList
} from '../../../shared/plugins/approval/plugin-consent-state'
import { logStartupMilestone } from '../../diagnostics/startup-diagnostics'
import type { PluginStartupState } from './plugin-startup-state'
import type { Store } from '../../persistence/loading-store/store'
import { isWorkspaceBoardAvailable } from '../../../shared/settings/workspace-board-availability'
import { PluginStatusBarState } from '../../plugins/status-bar/plugin-status-bar-state'
import { createDesktopPluginAppearance } from '../../plugins/appearance/desktop-plugin-appearance'
import {
  createPluginEditorTypographySource,
  watchPluginEditorTypography,
  type PluginEditorWindowZooms
} from '../../plugins/appearance/plugin-editor-typography'
import { getActiveTeamCapabilities } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import {
  teamPluginPolicySnapshot,
  watchTeamPluginPolicy
} from './team-plugin-policy-reconciliation'
import {
  findTeamPluginBlock,
  getRequiredTeamPlugins
} from '../../plugins/installation/plugin-team-install-policy'
import { isPluginSystemEffectivelyEnabled } from './idle-plugin-inventory'
import {
  createOfficialMarketplaceSeedRequester,
  createPluginAutoUpdateStartupController,
  createPluginEffectiveEnablementSync
} from './plugin-startup-background-tasks'

const PLUGIN_AUTO_UPDATE_STARTUP_DELAY_MS = 60_000
// Why: the official catalog fetch must not compete with first paint; opening the marketplace seeds sooner.
const PLUGIN_MARKETPLACE_SEED_STARTUP_DELAY_MS = 15_000

export type PluginSnapshotHelpers = {
  isUsablePluginLanguagePack: typeof isUsablePluginLanguagePack
  pluginFrameContentRevision: typeof pluginFrameContentRevision
}

export type PluginStartupHost = Pick<
  BindPluginRuntimeInput,
  'bindHostViews' | 'bindHostNotices' | 'openFrameDevTools' | 'flushPluginSettings'
> & {
  userDataPath: string
  hostVersion: string
  isPackaged: boolean
  bundledPluginRoot: string
  appPath: string
  catalogFetch?: typeof fetch
  isOnline: () => boolean
  setThemeSource: Parameters<typeof createDesktopPluginAppearance>[3]
  getDesktopFrameServices: NonNullable<PluginServiceOptions['getDesktopFrameServices']>
  /** Absent where plugins run outside the process that owns the windows. */
  editorWindowZooms?: PluginEditorWindowZooms
  bindSnapshot?: (
    service: PluginService,
    register: (cleanup: () => void) => void,
    initial: Promise<void>,
    helpers: PluginSnapshotHelpers
  ) => void
  bindShortcutClaims: (plugins: () => PluginService | null) => void
  registerImageHandler: (handler: (request: Request) => Promise<Response>) => () => void
  loadFrameStorageClear: () => Promise<(pluginKey: string) => Promise<void>>
}

export type InitializeMainProcessPluginsOptions = {
  activatedAtRuntime?: boolean
  reconcileTeamPolicyImmediately?: boolean
  consumeRuntimeActivation?: () => boolean
  consumeTeamPolicyWake?: () => boolean
  isDisposed?: () => boolean
}

const warnSafetyListRefresh = (error: unknown): void =>
  console.warn('[plugins] failed to refresh plugin safety list; using cached state:', error)

export async function initializeMainProcessPlugins(
  core: PluginStartupState,
  store: Store,
  host: PluginStartupHost,
  options?: InitializeMainProcessPluginsOptions
): Promise<void> {
  const { keybindings, runtime } = core
  if (!keybindings || !runtime) {
    throw new Error('Keybindings and runtime must be initialized before plugins')
  }
  const pluginSystemStartupStartedAt = performance.now()
  const pluginsDataDir = getPluginsDataDir(host.userDataPath)
  const killListService = new PluginKillListService({
    pluginsDataDir,
    fetcher: host.catalogFetch ? () => fetchPluginKillList(host.catalogFetch) : undefined
  })
  core.pluginKillListService = killListService
  await killListService.initialize()
  if (options?.isDisposed?.()) {
    return
  }
  const rollbacks: (() => void)[] = []
  const runRollbacks = (): void => {
    for (const undo of rollbacks.toReversed()) {
      try {
        undo()
      } catch {
        // Best-effort rollback so a later initialization retry starts cleanly.
      }
    }
  }
  try {
    const getPluginBlock = (key: string) => killListService.find(key) ?? findTeamPluginBlock(key)
    const installStatsService = new PluginInstallStatsService({
      pluginsDataDir,
      fetcher: host.catalogFetch ? () => fetchPluginInstallStats(host.catalogFetch) : undefined,
      // Why packaged only (like the safety list): dev and e2e runs must not reach the network unasked.
      isFetchAllowed: () =>
        isPluginSystemEffectivelyEnabled(store.getSettings()) &&
        (host.isPackaged || process.env.ORCA_PLUGIN_INSTALL_STATS === '1')
    })
    core.pluginInstallStatsService = installStatsService
    const unsubscribeInstallStats = installStatsService.onChanged(() => {
      broadcastToAllWindows('plugins:installCountsChanged')
    })
    rollbacks.push(() => {
      unsubscribeInstallStats()
      if (core.pluginInstallStatsService === installStatsService) {
        core.pluginInstallStatsService = null
      }
    })
    const pluginImageCache = new PluginImageCache(join(pluginsDataDir, 'image-cache'))
    const ensureMarketplaceServices = createLazyPluginMarketplaceServicesLoader({
      core,
      store,
      pluginsDataDir,
      userDataPath: host.userDataPath,
      hostVersion: host.hostVersion,
      imageCache: pluginImageCache,
      getPluginBlock
    })
    core.ensurePluginMarketplaceServices = ensureMarketplaceServices
    const requestOfficialMarketplaceSeed = createOfficialMarketplaceSeedRequester({
      core,
      store,
      ensureMarketplaceServices
    })
    const bundledPluginRoot = host.bundledPluginRoot
    const appearance = createDesktopPluginAppearance(
      store,
      () => core.pluginService,
      host.userDataPath,
      host.setThemeSource,
      (cleanup) => rollbacks.push(cleanup)
    )
    rollbacks.push(
      watchPluginEditorTypography({
        store,
        windows: host.editorWindowZooms,
        events: () => core.pluginService
      })
    )
    core.pluginService = new PluginService({
      userDataPath: host.userDataPath,
      hostVersion: host.hostVersion,
      // Feature flag: with the setting off or team policy disabled, discovery returns nothing.
      isPluginSystemEnabled: () => isPluginSystemEffectivelyEnabled(store.getSettings()),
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
      hostEntryPath: resolvePluginHostEntryPath(host.appPath, host.isPackaged),
      getDesktopFrameServices: host.getDesktopFrameServices,
      statusBar: new PluginStatusBarState(),
      appearance,
      editorTypography: createPluginEditorTypographySource(store, host.editorWindowZooms),
      bundledPluginRoot
    })
    const pluginService = core.pluginService
    host.bindShortcutClaims(() => core.pluginService)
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
    const autoUpdateScheduled = host.isPackaged || process.env.ORCA_PLUGIN_AUTO_UPDATE === '1'
    rollbacks.push(host.registerImageHandler(createLazyPluginImageHandler(core, pluginImageCache)))
    const requestBundledPluginBootstrap = createLazyBundledPluginBootstrapRequester(
      core,
      store,
      pluginService,
      bundledPluginRoot,
      host
    )
    rollbacks.push(
      killListService.onChanged(() => {
        void core.pluginService
          ?.reconcileActivationState()
          .catch((error) =>
            console.warn('[plugins] failed to apply plugin safety-list refresh:', error)
          )
      })
    )
    const autoUpdateStartup = createPluginAutoUpdateStartupController({
      core,
      pluginService,
      delayMs: PLUGIN_AUTO_UPDATE_STARTUP_DELAY_MS,
      isAutoUpdateWanted: () =>
        isPluginSystemEffectivelyEnabled(store.getSettings()) &&
        isPluginAutoUpdateOn(store.getSettings()),
      syncPluginAutoUpdate: (enabled) => {
        if (autoUpdateScheduled) {
          pluginAutoUpdater.sync(enabled)
        }
      }
    })
    rollbacks.push(() => autoUpdateStartup.dispose())
    const effectiveEnablementSync = createPluginEffectiveEnablementSync({
      store,
      isPackaged: host.isPackaged,
      requestBundledPluginBootstrap,
      requestOfficialMarketplaceSeed,
      refreshKillList: () => void killListService.refresh().catch(warnSafetyListRefresh),
      syncKillListPeriodicRefresh: (enabled) => killListService.syncPeriodicRefresh(enabled),
      autoUpdateStartup
    })
    rollbacks.push(
      store.onSettingsChanged((updates) => {
        if (updates.pluginSystemEnabled !== undefined || updates.pluginUpdatePolicy !== undefined) {
          effectiveEnablementSync.sync(updates.pluginUpdatePolicy !== undefined)
        }
        if ('pluginSystemEnabled' in updates || 'devPluginPaths' in updates) {
          // Main owns lifecycle refresh even when a caller crashes before its follow-up refresh.
          void pluginService.refresh().catch((error) => {
            console.warn('[plugins] failed to apply plugin settings change:', error)
          })
        }
      })
    )
    bindMainProcessPluginRuntimeAndEvents({
      pluginService,
      runtime,
      store,
      ensureMarketplaceServices,
      openFrameDevTools: host.openFrameDevTools,
      loadFrameStorageClear: host.loadFrameStorageClear,
      flushPluginSettings: host.flushPluginSettings,
      bindHostViews: host.bindHostViews,
      bindHostNotices: host.bindHostNotices,
      registerRollback: (undo) => rollbacks.push(undo)
    })
    if (options?.isDisposed?.()) {
      runRollbacks()
      return
    }
    const effectivelyEnabled = isPluginSystemEffectivelyEnabled(store.getSettings())
    effectiveEnablementSync.resetBaseline(effectivelyEnabled)
    const activatedAtRuntime = Boolean(
      (options?.consumeRuntimeActivation?.() || options?.activatedAtRuntime) && effectivelyEnabled
    )
    const reconcileTeamPolicyImmediately = Boolean(
      options?.consumeTeamPolicyWake?.() || options?.reconcileTeamPolicyImmediately
    )
    const initialPolicySnapshot = teamPluginPolicySnapshot()
    // Initialization discovers manifests only; workers/panel reads wait for explicit triggers.
    const initialRefresh = core.pluginService.initialize()
    host.bindSnapshot?.(pluginService, (cleanup) => rollbacks.push(cleanup), initialRefresh, {
      isUsablePluginLanguagePack,
      pluginFrameContentRevision
    })
    const initialRefreshScanId = core.pluginService.getLatestEnqueuedScanId()
    void initialRefresh
      .then(() => {
        logStartupMilestone('plugin-system-initialized', {
          durationMs: Number((performance.now() - pluginSystemStartupStartedAt).toFixed(2)),
          installedPlugins: core.pluginService?.getDiscovered().length ?? 0
        })
        autoUpdateStartup.onInitialDiscoverySettled(activatedAtRuntime)
      })
      .catch((error) => {
        console.warn('[plugins] failed to initialize plugin service:', error)
        autoUpdateStartup.onInitialDiscoveryFailed()
      })
    core.stopTeamPluginPolicy?.()
    const stopTeamPluginPolicy = watchTeamPluginPolicy(
      pluginService,
      ensureMarketplaceServices,
      reconcileTeamPolicyImmediately ? 0 : PLUGIN_MARKETPLACE_SEED_STARTUP_DELAY_MS,
      store,
      {
        initialRefresh: {
          snapshot: initialPolicySnapshot,
          scanId: initialRefreshScanId,
          promise: initialRefresh
        },
        onPolicyChanged: () => effectiveEnablementSync.sync()
      }
    )
    core.stopTeamPluginPolicy = stopTeamPluginPolicy
    rollbacks.push(() => {
      stopTeamPluginPolicy()
      if (core.stopTeamPluginPolicy === stopTeamPluginPolicy) {
        core.stopTeamPluginPolicy = null
      }
    })
    if (host.isPackaged && effectivelyEnabled) {
      void killListService.refresh().catch(warnSafetyListRefresh)
      killListService.syncPeriodicRefresh(true)
    }
    requestBundledPluginBootstrap()
    if (activatedAtRuntime) {
      requestOfficialMarketplaceSeed()
    } else if (effectivelyEnabled) {
      setTimeout(() => {
        if (host.isOnline()) {
          requestOfficialMarketplaceSeed()
        }
      }, PLUGIN_MARKETPLACE_SEED_STARTUP_DELAY_MS).unref?.()
    }
  } catch (error) {
    runRollbacks()
    throw error
  }
}

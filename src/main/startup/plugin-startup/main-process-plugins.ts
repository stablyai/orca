import { join } from 'node:path'
import { PluginImageCache } from '../../plugins/media/plugin-image-cache'
import { getPluginDesktopFrameServices } from '../../plugins/panels/desktop-actions/plugin-frame-desktop-services'
import { pluginHostVersion } from '../../../shared/plugins/installation/plugin-host-version'
import { app, BrowserWindow, net } from 'electron'
import { performance } from 'node:perf_hooks'
import { PluginService } from '../../plugins/plugin-service'
import { PluginKillListService } from '../../plugins/catalog/plugin-kill-list-service'
import { PluginInstallStatsService } from '../../plugins/catalog/plugin-install-stats-service'
import { getCatalogManagingTeams } from '../../plugins/catalog/plugin-marketplace-team-policy'
import { createLazyPluginMarketplaceServicesLoader } from './lazy-plugin-marketplace-services'
import { LazyPluginAutoUpdater } from './lazy-plugin-auto-updater'
import {
  ApprovedChatAppsService,
  bindApprovedChatApps
} from '../../plugins/chat-apps/chat-app-approval'
import {
  PLUGIN_CHAT_APPS_ENABLED,
  PLUGIN_CHAT_APPS_UNCHECKED
} from '../../../shared/plugins/contributions/plugin-chat-app-contribution'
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
import { logStartupMilestone } from '../../diagnostics/startup-diagnostics'
import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { Store } from '../../persistence/loading-store/store'
import { isWorkspaceBoardAvailable } from '../../../shared/settings/workspace-board-availability'
import { PluginStatusBarState } from '../../plugins/status-bar/plugin-status-bar-state'
import { createDesktopPluginAppearance } from '../../plugins/appearance/desktop-plugin-appearance'
import {
  createPluginEditorTypographySource,
  watchPluginEditorTypography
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
  pluginServiceChordSource,
  setPluginChordSource
} from '../../plugins/commands/plugin-chord-claims'
import {
  createOfficialMarketplaceSeedRequester,
  createPluginAutoUpdateStartupController,
  createPluginEffectiveEnablementSync
} from './plugin-startup-background-tasks'

const PLUGIN_AUTO_UPDATE_STARTUP_DELAY_MS = 60_000
// Why: the official catalog fetch must not compete with first paint; opening the marketplace seeds sooner.
const PLUGIN_MARKETPLACE_SEED_STARTUP_DELAY_MS = 15_000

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
  const killListService = new PluginKillListService(pluginsDataDir)
  core.pluginKillListService = killListService
  const approvedChatApps =
    PLUGIN_CHAT_APPS_ENABLED && !PLUGIN_CHAT_APPS_UNCHECKED
      ? new ApprovedChatAppsService(pluginsDataDir)
      : null
  bindApprovedChatApps(approvedChatApps)
  const publishedLists = [killListService, ...(approvedChatApps ? [approvedChatApps] : [])]
  await Promise.all(publishedLists.map((list) => list.initialize()))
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
      // Why packaged only (like the safety list): dev and e2e runs must not reach the network unasked.
      isFetchAllowed: () =>
        isPluginSystemEffectivelyEnabled(store.getSettings()) &&
        (app.isPackaged || process.env.ORCA_PLUGIN_INSTALL_STATS === '1')
    })
    core.pluginInstallStatsService = installStatsService
    const unsubscribeInstallStats = installStatsService.onChanged(() => {
      for (const window of BrowserWindow.getAllWindows()) {
        if (!window.isDestroyed()) {
          window.webContents.send('plugins:installCountsChanged')
        }
      }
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
      userDataPath: app.getPath('userData'),
      hostVersion: pluginHostVersion(app.getVersion()),
      imageCache: pluginImageCache,
      getPluginBlock
    })
    core.ensurePluginMarketplaceServices = ensureMarketplaceServices
    const requestOfficialMarketplaceSeed = createOfficialMarketplaceSeedRequester({
      core,
      store,
      ensureMarketplaceServices
    })
    const bundledPluginRoot = bundledPluginRootForApp(app)
    const appearance = createDesktopPluginAppearance(
      store,
      () => core.pluginService,
      (cleanup) => rollbacks.push(cleanup)
    )
    rollbacks.push(watchPluginEditorTypography({ store, events: () => core.pluginService }))
    core.pluginService = new PluginService({
      userDataPath: app.getPath('userData'),
      hostVersion: pluginHostVersion(app.getVersion()),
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
      hostEntryPath: resolvePluginHostEntryPath(app.getAppPath(), app.isPackaged),
      getDesktopFrameServices: getPluginDesktopFrameServices,
      statusBar: new PluginStatusBarState(),
      appearance,
      editorTypography: createPluginEditorTypographySource(store),
      bundledPluginRoot
    })
    const pluginService = core.pluginService
    setPluginChordSource(pluginServiceChordSource(() => core.pluginService))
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
    rollbacks.push(registerPluginImageProtocol(core, pluginImageCache))
    const requestBundledPluginBootstrap = createLazyBundledPluginBootstrapRequester(
      core,
      store,
      pluginService,
      bundledPluginRoot
    )
    const applyPublishedList = (): void => {
      void core.pluginService
        ?.reconcileActivationState()
        .catch((error) =>
          console.warn('[plugins] failed to apply plugin safety-list refresh:', error)
        )
    }
    rollbacks.push(...publishedLists.map((list) => list.onChanged(applyPublishedList)))
    const refreshPublishedLists = (): void =>
      publishedLists.forEach((list) => void list.refresh().catch(warnSafetyListRefresh))
    const syncPublishedListRefresh = (enabled: boolean): void =>
      publishedLists.forEach((list) => list.syncPeriodicRefresh(enabled))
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
      isPackaged: app.isPackaged,
      requestBundledPluginBootstrap,
      requestOfficialMarketplaceSeed,
      refreshKillList: refreshPublishedLists,
      syncKillListPeriodicRefresh: syncPublishedListRefresh,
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
    if (app.isPackaged && effectivelyEnabled) {
      refreshPublishedLists()
      syncPublishedListRefresh(true)
    }
    requestBundledPluginBootstrap()
    if (activatedAtRuntime) {
      requestOfficialMarketplaceSeed()
    } else if (effectivelyEnabled) {
      setTimeout(() => {
        if (net.isOnline()) {
          requestOfficialMarketplaceSeed()
        }
      }, PLUGIN_MARKETPLACE_SEED_STARTUP_DELAY_MS).unref?.()
    }
  } catch (error) {
    runRollbacks()
    throw error
  }
}

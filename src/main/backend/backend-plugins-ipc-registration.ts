import { networkInterfaces } from 'node:os'
import { dirname } from 'node:path'
import { getAppEnvironment } from '#shared/app-lifecycle/app-environment'
import type { BackendBootstrap } from '#shared/backend/backend-service-constants'
import { isLinkLocalAddress } from '#shared/network/link-local-address'
import { areFloatingWorkspaceShortcutsActive } from '#shared/settings/floating-workspace-cohort'
import { broadcastToAllWindows } from '../host/full-window-broadcast-port'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-group'
import { registerLazyPluginHandlers } from '../ipc/plugins/lazy-plugins-ipc'
import { getPluginSystemToggleForRpc } from '../runtime/rpc/methods/plugins/plugin-rpc-slots'
import type { Store } from '../persistence/loading-store/store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { PluginStartupHost } from '../startup/plugin-startup/main-process-plugins'
import type { PluginStartupState } from '../startup/plugin-startup/plugin-startup-state'
import type { BackendServiceCleanup } from './service-composition'

export function flushPluginSettings(store: Store): Promise<void> {
  return store.flushPendingAsync({ trackedOnly: true })
}

function isOnline(): boolean {
  try {
    return Object.values(networkInterfaces()).some((addresses) =>
      addresses?.some(({ address, internal }) => !internal && !isLinkLocalAddress(address))
    )
  } catch {
    return false
  }
}

async function deferFrameClear(pluginKey: string): Promise<void> {
  const { markPendingPluginFrameClear } =
    await import('../plugins/panels/guest-isolation/plugin-frame-storage-cleanup')
  await markPendingPluginFrameClear(getAppEnvironment().getPath('userData'), pluginKey)
}

async function loadHost(store: Store): Promise<{ pluginStartupHost: PluginStartupHost }> {
  const [{ pluginHostVersion }, { resolveBundledPluginRoot }, { cloudSessionFetch }] =
    await Promise.all([
      import('#shared/plugins/installation/plugin-host-version'),
      import('../plugins/bootstrap/plugin-bundled-bootstrap'),
      import('../network/main-session-fetch')
    ])
  const app = getAppEnvironment()
  const appPath = app.getAppPath()
  const isPackaged = app.isPackaged()
  return {
    pluginStartupHost: {
      userDataPath: app.getPath('userData'),
      appPath,
      isPackaged,
      hostVersion: pluginHostVersion(app.getVersion()),
      bundledPluginRoot: resolveBundledPluginRoot({
        appPath,
        isPackaged,
        resourcesPath: process.resourcesPath ?? dirname(appPath)
      }),
      catalogFetch: cloudSessionFetch,
      isOnline,
      setThemeSource: () => {},
      bindShortcutClaims: () => {},
      getDesktopFrameServices: () => null,
      registerImageHandler: () => () => {},
      bindHostViews: () => {},
      bindHostNotices: (service) => {
        service.onChanged((event) => broadcastToAllWindows('plugins:changed', event))
      },
      loadFrameStorageClear: async () => deferFrameClear,
      flushPluginSettings: () => flushPluginSettings(store)
    }
  }
}

export async function startBackendPlugins(
  runtime: OrcaRuntimeService,
  store: Store,
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  shortcuts: BackendBootstrap['pluginShortcuts']
): Promise<PluginStartupState> {
  const core: PluginStartupState = {
    runtime,
    keybindings: {
      getOverrides: () => shortcuts?.overrides ?? store.getSettings().keybindings ?? {},
      committedFloatingWorkspaceShortcutsActive: () =>
        shortcuts?.floating ?? areFloatingWorkspaceShortcutsActive(store.getSettings())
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
  registerCleanup(async () => {
    core.stopTeamPluginPolicy?.()
    core.stopTeamPluginPolicy = null
    core.stopLazyPluginWatchers?.()
    core.onPluginsInitialized = null
    if (core.pluginService || core.pendingPluginInitialization) {
      const { abortPluginGitForShutdown } =
        await import('../plugins/installation/plugin-git-repository')
      abortPluginGitForShutdown()
      await core.pendingPluginInitialization
      const { disposeAbortedPluginInitialization } =
        await import('../startup/plugin-startup/disabled-plugin-reconciliation')
      await disposeAbortedPluginInitialization(core)
    }
    await core.pendingDisabledPluginAutomationPersistence
  })
  try {
    const { setupMainProcessPlugins } =
      await import('../startup/plugin-startup/lazy-main-process-plugins')
    await setupMainProcessPlugins(core, store, () => loadHost(store))
  } catch (error) {
    console.warn('[plugins] failed to initialize plugins:', error)
  }
  const toggle = getPluginSystemToggleForRpc()
  if (toggle) {
    toggle.flushPluginSettings = () => flushPluginSettings(store)
  }
  void import('../plugins/installation/plugin-git-temp-sweep')
    .then(({ scheduleStalePluginGitTempSweep }) => scheduleStalePluginGitTempSweep())
    .catch((error: unknown) => console.warn('[plugins] failed to schedule Git cleanup:', error))
  return core
}

const profileWrites = new Set([
  'plugins:consent',
  'plugins:setEnabled',
  'plugins:remove',
  'plugins:installMarketplacePlugin'
])

export function registerBackendPluginHandlers(
  core: PluginStartupState,
  store: Store,
  registrar: IpcHandleRegistrar
): void {
  registerLazyPluginHandlers({
    ipc: {
      handle(channel, listener) {
        if (!profileWrites.has(channel)) {
          registrar.handle(channel, listener)
          return
        }
        registrar.handle(channel, async (event, ...args) => {
          const result = await listener(event, ...args)
          await flushPluginSettings(store)
          return result
        })
      }
    },
    store,
    getUserDataPath: () => getAppEnvironment().getPath('userData'),
    getAppVersion: () => getAppEnvironment().getVersion(),
    getPluginService: () => core.pluginService,
    isPluginInitializationInFlight: () => Boolean(core.pendingPluginInitialization),
    ensurePluginsInitialized: core.ensurePluginsInitialized ?? undefined,
    onPluginsInitialized: (listener) => {
      core.onPluginsInitialized = listener
    },
    marketplaceServices: {
      load: async () => {
        if (!core.ensurePluginMarketplaceServices) {
          await core.ensurePluginsInitialized?.()
        }
        if (!core.ensurePluginMarketplaceServices) {
          throw new Error('Plugin marketplace services are not available')
        }
        return core.ensurePluginMarketplaceServices()
      },
      getAutoUpdateState: () =>
        core.pluginAutoUpdater?.getState() ?? { updated: {}, needsReview: {} },
      takeUpdateReviewNotices: () => core.pluginUpdateReviewNotices?.take() ?? Promise.resolve([]),
      getInstallCounts: () =>
        core.pluginInstallStatsService?.getInstallCounts() ?? Promise.resolve({})
    },
    loadFrameHost: async () => ({
      bindPluginFrameGuests: () => {},
      revokeUnapprovedPluginFrames: async () => {},
      preparePluginFrameGuest: async () => null,
      clearPluginFrameStorage: deferFrameClear
    })
  })
}

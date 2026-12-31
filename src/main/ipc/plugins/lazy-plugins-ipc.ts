import type { Store } from '../../persistence/loading-store/store'
import type * as PluginFrameGuests from '../../plugins/panels/guest-isolation/plugin-frame-guest-sessions'
import type { PluginService } from '../../plugins/plugin-service'
import type { IpcHandleListener, IpcHandleRegistrar } from '../lazy-ipc-group'
import {
  PLUGIN_MARKETPLACE_IPC_CHANNELS,
  type PluginMarketplaceHandlerServicesSource
} from './lazy-plugin-marketplaces-ipc'
import {
  hasActiveTeamPluginPolicy,
  listIdlePluginsWhileDisabled
} from '../../startup/plugin-startup/idle-plugin-inventory'

const CORE_PLUGIN_IPC_CHANNELS = [
  'plugins:list',
  'plugins:takeRequiredPluginFailures',
  'plugins:getInstalledManifest',
  'plugins:listLanguagePacks',
  'plugins:listThemes',
  'plugins:listTerminalThemes',
  'plugins:listIconThemes',
  'plugins:loadIconTheme',
  'plugins:listSyntaxes',
  'plugins:loadSyntax',
  'plugins:consent',
  'plugins:setEnabled',
  'plugins:readPanelEntry',
  'plugins:readTaskSourceEntry',
  'plugins:readCustomEditorEntry',
  'plugins:openPanelPush',
  'plugins:closePanelPush',
  'plugins:statusBarState',
  'plugins:editorSaveHook',
  'plugins:getSettings',
  'plugins:setSetting',
  'plugins:readNewFileTemplate',
  'plugins:panelImage',
  'plugins:resolveGitSource',
  'plugins:install',
  'plugins:remove',
  'plugins:panelAction',
  'plugins:panelState',
  'plugins:invokeCommand',
  'plugins:getLogs',
  'plugins:refresh'
] as const

const EMPTY_AUTO_UPDATE_STATE = { updated: {}, needsReview: {} }
const EMPTY_REQUIRED_PLUGIN_FAILURES = { pluginKeys: [] as const, notify: false }

function fastPathResultWhenPluginRuntimeUnloaded(
  channel: string
): { hit: true; value: unknown } | { hit: false } {
  switch (channel) {
    case 'plugins:listLanguagePacks':
    case 'plugins:listThemes':
    case 'plugins:listTerminalThemes':
    case 'plugins:listIconThemes':
    case 'plugins:listSyntaxes':
    case 'plugins:takeUpdateReviewNotices':
      return { hit: true, value: [] }
    case 'plugins:takeRequiredPluginFailures':
      return { hit: true, value: EMPTY_REQUIRED_PLUGIN_FAILURES }
    case 'plugins:loadIconTheme':
    case 'plugins:loadSyntax':
      return { hit: true, value: null }
    case 'plugins:statusBarState':
    case 'plugins:getInstallCounts':
      return { hit: true, value: {} }
    case 'plugins:getAutoUpdateState':
      return { hit: true, value: EMPTY_AUTO_UPDATE_STATE }
    case 'plugins:closePanelPush':
      return { hit: true, value: undefined }
    default:
      return { hit: false }
  }
}

export type LoadPluginFrameHost = () => Promise<
  Pick<
    typeof PluginFrameGuests,
    | 'bindPluginFrameGuests'
    | 'revokeUnapprovedPluginFrames'
    | 'preparePluginFrameGuest'
    | 'clearPluginFrameStorage'
  >
>

export type LazyPluginHandlersOptions = {
  ipc: IpcHandleRegistrar
  loadFrameHost: LoadPluginFrameHost
  getUserDataPath: () => string
  getAppVersion: () => string
  store: Store
  getPluginService: () => PluginService | null | undefined
  isPluginInitializationInFlight?: () => boolean
  ensurePluginsInitialized?: () => Promise<PluginService | null>
  marketplaceServices?: PluginMarketplaceHandlerServicesSource
  onPluginsInitialized?: (listener: () => void) => void
}

/**
 * Registers all `plugins:*` IPC channels without importing the plugin runtime at boot.
 * Read-only startup queries short-circuit when plugins are disabled and absent on disk;
 * any active or mutating call loads the real plugin runtime and handlers on demand.
 */
export function registerLazyPluginHandlers(options: LazyPluginHandlersOptions): void {
  const {
    ipc,
    loadFrameHost,
    getUserDataPath,
    getAppVersion,
    store,
    getPluginService,
    isPluginInitializationInFlight,
    ensurePluginsInitialized,
    marketplaceServices,
    onPluginsInitialized
  } = options
  let loadedHandlers: Map<string, IpcHandleListener> | null = null
  let loadingPromise: Promise<Map<string, IpcHandleListener>> | null = null

  const ensureLoaded = (): Promise<Map<string, IpcHandleListener>> => {
    if (loadedHandlers) {
      return Promise.resolve(loadedHandlers)
    }
    if (!loadingPromise) {
      let pending: Promise<Map<string, IpcHandleListener>> | null = null
      pending = (async () => {
        try {
          const pluginService =
            getPluginService() ??
            (ensurePluginsInitialized ? await ensurePluginsInitialized() : null)
          if (!pluginService) {
            throw new Error('Plugin service is not available on this runtime')
          }
          const { registerPluginHandlers } = await import('./plugins')
          const handlers = new Map<string, IpcHandleListener>()
          registerPluginHandlers(
            store,
            pluginService,
            marketplaceServices,
            {
              handle: (channel, listener) => {
                handlers.set(channel, listener)
              }
            },
            loadFrameHost
          )
          loadedHandlers = handlers
          return handlers
        } catch (error) {
          if (loadingPromise === pending) {
            loadingPromise = null
          }
          throw error
        }
      })()
      loadingPromise = pending
    }
    return loadingPromise
  }

  const channels: readonly string[] = marketplaceServices
    ? [...CORE_PLUGIN_IPC_CHANNELS, ...PLUGIN_MARKETPLACE_IPC_CHANNELS]
    : CORE_PLUGIN_IPC_CHANNELS

  const isPluginRuntimeIdle = (): boolean => {
    if (
      loadedHandlers ||
      loadingPromise ||
      getPluginService() ||
      isPluginInitializationInFlight?.()
    ) {
      return false
    }
    const settings = store.getSettings()
    return (
      settings.pluginSystemEnabled !== true &&
      (!Array.isArray(settings.devPluginPaths) || settings.devPluginPaths.length === 0) &&
      !hasActiveTeamPluginPolicy()
    )
  }

  for (const channel of channels) {
    ipc.handle(channel, async (event, ...args) => {
      if (loadedHandlers) {
        const fn = loadedHandlers.get(channel)
        if (!fn) {
          throw new Error(`No lazy IPC handler registered for ${channel}`)
        }
        return fn(event, ...args)
      }
      if (isPluginRuntimeIdle()) {
        if (channel === 'plugins:list') {
          return listIdlePluginsWhileDisabled({
            userDataPath: getUserDataPath(),
            appVersion: getAppVersion(),
            settings: store.getSettings()
          })
        }
        if (channel === 'plugins:getInstalledManifest') {
          const raw = args[0]
          const pluginKey =
            raw &&
            typeof raw === 'object' &&
            'pluginKey' in raw &&
            typeof raw.pluginKey === 'string'
              ? raw.pluginKey
              : null
          if (!pluginKey || pluginKey.length === 0) {
            throw new Error('Invalid pluginKey for plugins:getInstalledManifest')
          }
          const { readInstalledPluginManifestWhileDisabled } =
            await import('../../plugins/discovery/plugin-client-list')
          return readInstalledPluginManifestWhileDisabled({
            userDataPath: getUserDataPath(),
            appVersion: getAppVersion(),
            settings: store.getSettings(),
            pluginKey
          })
        }
        const fast = fastPathResultWhenPluginRuntimeUnloaded(channel)
        if (fast.hit) {
          return fast.value
        }
      }
      const handlers = await ensureLoaded()
      const fn = handlers.get(channel)
      if (!fn) {
        throw new Error(`No lazy IPC handler registered for ${channel}`)
      }
      return fn(event, ...args)
    })
  }

  onPluginsInitialized?.(() => {
    void ensureLoaded().catch((error: unknown) =>
      console.warn('[plugins] failed to bind desktop plugin IPC handlers:', error)
    )
  })
  if (getPluginService()) {
    void ensureLoaded().catch((error: unknown) =>
      console.warn('[plugins] failed to bind desktop plugin IPC handlers:', error)
    )
  }
}

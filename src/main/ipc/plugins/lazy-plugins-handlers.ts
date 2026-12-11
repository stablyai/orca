import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../../plugins/plugin-service'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import {
  registerLazyPluginMarketplaceHandlers,
  type PluginMarketplaceHandlerServicesSource
} from './lazy-plugin-marketplaces-ipc'
import { registerPluginStatusBarHandlers } from './plugin-status-bar-ipc'

const PLUGIN_CORE_IPC_CHANNELS = [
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
  'plugins:openPanelPush',
  'plugins:closePanelPush',
  'plugins:panelAction',
  'plugins:panelState',
  'plugins:invokeCommand',
  'plugins:getLogs',
  'plugins:refresh'
] as const

const PLUGIN_FRAME_ENTRY_IPC_CHANNELS = [
  'plugins:readPanelEntry',
  'plugins:readCustomEditorEntry'
] as const
const PLUGIN_MANAGEMENT_IPC_CHANNELS = [
  'plugins:readNewFileTemplate',
  'plugins:panelImage',
  'plugins:resolveGitSource',
  'plugins:install',
  'plugins:remove'
] as const
const PLUGIN_SETTINGS_IPC_CHANNELS = ['plugins:getSettings', 'plugins:setSetting'] as const
const PLUGIN_EDITOR_SAVE_HOOK_IPC_CHANNELS = ['plugins:editorSaveHook'] as const

let stopActiveKillListWatch: (() => void) | null = null

/** Registers only startup-required plugin watchers eagerly; defers zod-heavy plugin IPC handlers until first invoke. */
export function registerLazyPluginHandlers(
  store: Store,
  pluginService: PluginService,
  marketplaceServices?: PluginMarketplaceHandlerServicesSource
): void {
  registerLazyIpcHandleGroup(PLUGIN_CORE_IPC_CHANNELS, async (ipc) => {
    const { registerPluginCoreIpcHandlers } = await import('./plugins')
    registerPluginCoreIpcHandlers(store, pluginService, ipc)
  })

  stopActiveKillListWatch?.()
  stopActiveKillListWatch = null
  let frameGuestsBound: Promise<void> | null = null
  const ensurePluginFrameGuestsBound = (): Promise<void> => {
    stopActiveKillListWatch?.()
    stopActiveKillListWatch = null
    if (!frameGuestsBound) {
      const pending = import('../../plugins/panels/guest-isolation/plugin-frame-guest-sessions')
        .then(async ({ bindPluginFrameGuests, revokeUnapprovedPluginFrames }) => {
          bindPluginFrameGuests(pluginService)
          await revokeUnapprovedPluginFrames()
        })
        .catch((error: unknown) => {
          if (frameGuestsBound === pending) {
            frameGuestsBound = null
          }
          throw error
        })
      frameGuestsBound = pending
    }
    return frameGuestsBound
  }
  const hasKillListedPlugin = (): boolean =>
    pluginService
      .getDiscovered()
      .some(
        (plugin) =>
          Boolean(plugin.pluginKey) &&
          Boolean(pluginService.options.getPluginKillListEntry?.(plugin.pluginKey!))
      )
  if (hasKillListedPlugin()) {
    void ensurePluginFrameGuestsBound().catch(() => undefined)
  } else {
    stopActiveKillListWatch = pluginService.onChanged(() => {
      if (hasKillListedPlugin()) {
        void ensurePluginFrameGuestsBound().catch(() => undefined)
      }
    })
  }

  registerLazyIpcHandleGroup(PLUGIN_FRAME_ENTRY_IPC_CHANNELS, async (ipc) => {
    const [, { registerPluginFrameEntryHandlers }] = await Promise.all([
      ensurePluginFrameGuestsBound(),
      import('./plugin-frame-entry-ipc')
    ])
    registerPluginFrameEntryHandlers(store, pluginService, ipc)
  })
  registerPluginStatusBarHandlers(pluginService)

  registerLazyIpcHandleGroup(PLUGIN_EDITOR_SAVE_HOOK_IPC_CHANNELS, async (ipc) => {
    const { registerPluginEditorSaveHookHandler } = await import('./plugin-editor-save-hook-ipc')
    registerPluginEditorSaveHookHandler(ipc)
  })
  registerLazyIpcHandleGroup(PLUGIN_SETTINGS_IPC_CHANNELS, async (ipc) => {
    const { registerPluginSettingsHandlers } = await import('./plugin-settings-ipc')
    registerPluginSettingsHandlers(pluginService, ipc)
  })
  registerLazyIpcHandleGroup(PLUGIN_MANAGEMENT_IPC_CHANNELS, async (ipc) => {
    const { registerPluginManagementHandlers } = await import('./plugin-management-ipc')
    registerPluginManagementHandlers(store, pluginService, ipc)
  })
  if (marketplaceServices) {
    registerLazyPluginMarketplaceHandlers(
      pluginService,
      marketplaceServices,
      () => store.getSettings(),
      async (pluginKey, reviewedFingerprint) => {
        const { applyPluginConsent } = await import('../../plugins/activation/plugin-enablement')
        await applyPluginConsent({
          store,
          pluginService,
          pluginKey,
          reviewedFingerprint,
          decision: 'approve'
        })
      }
    )
  }
}

import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'
import type { PluginService } from '../../plugins/plugin-service'
import { pluginStatusBarRevision } from '../../plugins/status-bar/plugin-status-bar-state'
import {
  PLUGIN_PANEL_BADGES_CHANGED_CHANNEL,
  PLUGIN_STATUS_BAR_CHANGED_CHANNEL
} from '#shared/plugins/contributions/plugin-status-bar-state'
import type { IpcHandleRegistrar } from '../lazy-ipc-group'

/** Desktop windows read the workers' item and badge snapshots, then receive updates. */
export function registerPluginStatusBarHandlers(
  pluginService: PluginService,
  ipc: IpcHandleRegistrar
): void {
  const { statusBar, panelBadges } = pluginService.options
  ipc.handle('plugins:statusBarState', () => statusBar?.snapshot() ?? {})
  ipc.handle('plugins:panelBadgeState', () => panelBadges?.snapshot() ?? {})
  if (!statusBar && !panelBadges) {
    return
  }
  // Disable, removal and update all notify a change; a refresh in flight is not one of them.
  pluginService.onChanged(() => {
    const revisionOf = (pluginKey: string): string | null => {
      const plugin = pluginService.findApprovedPlugin(pluginKey, true)
      return plugin ? pluginStatusBarRevision(plugin) : null
    }
    statusBar?.prune(revisionOf)
    panelBadges?.prune(revisionOf)
  })
  statusBar?.onChanged((overrides) => {
    broadcastToAllWindows(PLUGIN_STATUS_BAR_CHANGED_CHANNEL, overrides)
  })
  panelBadges?.onChanged((badges) => {
    broadcastToAllWindows(PLUGIN_PANEL_BADGES_CHANGED_CHANNEL, badges)
  })
}

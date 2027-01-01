import { PLUGIN_USAGE_CHANGED_CHANNEL } from '#shared/plugins/contributions/plugin-usage-provider-contribution'
import { broadcastToAllWindows } from '../../host/full-window-broadcast-port'
import type { PluginService } from '../../plugins/plugin-service'
import { pluginStatusBarRevision } from '../../plugins/status-bar/plugin-status-bar-state'
import { PLUGIN_STATUS_BAR_CHANGED_CHANNEL } from '#shared/plugins/contributions/plugin-status-bar-state'
import type { IpcHandleRegistrar } from '../lazy-ipc-group'

/** Desktop windows read the workers' status bar changes, then hear each new snapshot. */
export function registerPluginStatusBarHandlers(
  pluginService: PluginService,
  ipc: IpcHandleRegistrar
): void {
  const { statusBar, usage } = pluginService.options
  ipc.handle('plugins:usageState', () => usage?.snapshot() ?? [])
  if (usage) {
    pluginService.onChanged(() =>
      usage.prune((key) => pluginService.findApprovedPlugin(key, true) !== null)
    )
    usage.onChanged((readings) => broadcastToAllWindows(PLUGIN_USAGE_CHANGED_CHANNEL, readings))
  }
  ipc.handle('plugins:statusBarState', () => statusBar?.snapshot() ?? {})
  if (!statusBar) {
    return
  }
  // Disable, removal and update all notify a change; a refresh in flight is not one of them.
  pluginService.onChanged(() =>
    statusBar.prune((pluginKey) => {
      const plugin = pluginService.findApprovedPlugin(pluginKey, true)
      return plugin ? pluginStatusBarRevision(plugin) : null
    })
  )
  statusBar.onChanged((overrides) => {
    broadcastToAllWindows(PLUGIN_STATUS_BAR_CHANGED_CHANNEL, overrides)
  })
}

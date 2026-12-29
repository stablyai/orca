import { BrowserWindow, ipcMain } from 'electron'
import type { PluginService } from '../../plugins/plugin-service'
import { pluginUsageProviderRevision } from '../../plugins/usage-providers/plugin-usage-provider-state'
import { PLUGIN_USAGE_PROVIDERS_CHANGED_CHANNEL } from '#shared/plugins/contributions/plugin-usage-provider-state'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

/** Desktop windows read the workers' usage provider readings, then hear each new snapshot. */
export function registerPluginUsageProviderHandlers(
  pluginService: PluginService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const { usageProviders } = pluginService.options
  ipc.handle('plugins:usageProvidersState', () => usageProviders?.snapshot() ?? {})
  if (!usageProviders) {
    return
  }
  // Disable, removal and update all notify a change; a refresh in flight is not one of them.
  pluginService.onChanged(() =>
    usageProviders.prune((pluginKey) => {
      const plugin = pluginService.findApprovedPlugin(pluginKey, true)
      return plugin ? pluginUsageProviderRevision(plugin) : null
    })
  )
  usageProviders.onChanged((overrides) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(PLUGIN_USAGE_PROVIDERS_CHANGED_CHANNEL, overrides)
      }
    }
  })
}

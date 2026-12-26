import { BrowserWindow, ipcMain } from 'electron'
import { PLUGIN_USAGE_PROVIDERS_CHANGED_CHANNEL } from '../../../shared/plugins/contributions/plugin-usage-provider-channel'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { PluginService } from '../../plugins/plugin-service'

export function registerPluginUsageProviderHandlers(
  pluginService: PluginService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const { usageProviders } = pluginService
  ipc.handle('plugins:usageProviders', () => usageProviders.snapshot())
  const publish = (readings: ReturnType<typeof usageProviders.snapshot>): void => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) {
        window.webContents.send(PLUGIN_USAGE_PROVIDERS_CHANGED_CHANNEL, readings)
      }
    }
  }
  usageProviders.onChanged(publish)
  // An idle desktop may have read [] before a resident worker started and IPC was bound.
  const initial = usageProviders.snapshot()
  if (initial.length > 0) {
    publish(initial)
  }
}

import { BrowserWindow, ipcMain } from 'electron'
import type { PluginService } from '../../plugins/plugin-service'
import { pluginWorkspaceItemsRevision } from '../../plugins/workspace-items/plugin-workspace-items-state'
import { PLUGIN_WORKSPACE_ITEMS_CHANGED_CHANNEL } from '../../../shared/plugins/contributions/plugin-workspace-item-contribution'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

/** Desktop windows read workers' workspace sidebar items, then subscribe to updates. */
export function registerPluginWorkspaceItemsHandlers(
  pluginService: PluginService,
  ipc: IpcHandleRegistrar = ipcMain
): void {
  const { workspaceItems } = pluginService.options
  ipc.handle('plugins:workspaceItemsState', () => workspaceItems?.snapshot() ?? {})
  if (!workspaceItems) {
    return
  }
  const lastWorkerStates = new Map<string, string>()
  pluginService.onChanged(() => {
    const previousStates = new Map(lastWorkerStates)
    workspaceItems.prune((pluginKey) => {
      const state = pluginService.workerState(pluginKey).state
      const previous = previousStates.get(pluginKey)
      // Clear once when leaving `running`, but keep fresh items published during restart `activate()`.
      if (
        (previous === 'running' && state !== 'running') ||
        state === 'inactive' ||
        state === 'errored'
      ) {
        return null
      }
      const plugin = pluginService.findApprovedPlugin(pluginKey, true)
      return plugin ? pluginWorkspaceItemsRevision(plugin) : null
    })
    for (const pluginKey of new Set([...previousStates.keys(), ...lastWorkerStates.keys()])) {
      const state = pluginService.workerState(pluginKey).state
      if (
        state === 'inactive' ||
        state === 'errored' ||
        !pluginService.findApprovedPlugin(pluginKey, true)
      ) {
        lastWorkerStates.delete(pluginKey)
      } else {
        lastWorkerStates.set(pluginKey, state)
      }
    }
    for (const plugin of pluginService.getDiscovered()) {
      if (plugin.pluginKey) {
        const state = pluginService.workerState(plugin.pluginKey).state
        if (state === 'running' || state === 'restarting') {
          lastWorkerStates.set(plugin.pluginKey, state)
        }
      }
    }
  })
  workspaceItems.onChanged((patch) => {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed() && !window.webContents.isDestroyed()) {
        window.webContents.send(PLUGIN_WORKSPACE_ITEMS_CHANGED_CHANNEL, patch)
      }
    }
  })
}

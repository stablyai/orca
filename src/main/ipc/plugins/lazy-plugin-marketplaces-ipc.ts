import { ipcMain } from 'electron'
import { registerLazyIpcHandleGroup, type IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { PluginService } from '../../plugins/plugin-service'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { PluginApproveConsent, PluginMarketplaceHandlerServices } from './plugin-marketplaces'

export const PLUGIN_MARKETPLACE_IPC_CHANNELS = [
  'plugins:suggestForFileType',
  'plugins:listMarketplaces',
  'plugins:addMarketplace',
  'plugins:removeMarketplace',
  'plugins:refreshMarketplaces',
  'plugins:listMarketplacePlugins',
  'plugins:previewMarketplacePlugin',
  'plugins:installMarketplacePlugin',
  'plugins:previewMarketplaceUpdate',
  'plugins:getAutoUpdateState',
  'plugins:takeUpdateReviewNotices',
  'plugins:getInstallCounts',
  'plugins:getRollbackVersion',
  'plugins:rollbackMarketplacePlugin'
] as const

export type PluginMarketplaceHandlerServicesSource =
  | PluginMarketplaceHandlerServices
  | (() => Promise<PluginMarketplaceHandlerServices>)

export function registerLazyPluginMarketplaceHandlers(
  pluginService: PluginService,
  services: PluginMarketplaceHandlerServicesSource,
  getSettings: () => GlobalSettings,
  approveConsent: PluginApproveConsent,
  registrar: IpcHandleRegistrar = ipcMain
): void {
  if (registrar === ipcMain) {
    for (const channel of PLUGIN_MARKETPLACE_IPC_CHANNELS) {
      ipcMain.removeHandler(channel)
    }
  }
  registerLazyIpcHandleGroup(
    PLUGIN_MARKETPLACE_IPC_CHANNELS,
    async (ipc) => {
      const [{ registerPluginMarketplaceHandlers }, resolvedServices] = await Promise.all([
        import('./plugin-marketplaces'),
        typeof services === 'function' ? services() : services
      ])
      registerPluginMarketplaceHandlers(
        pluginService,
        resolvedServices,
        getSettings,
        approveConsent,
        ipc
      )
    },
    registrar
  )
}

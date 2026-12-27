import { ipcMain } from 'electron'
import { registerLazyIpcHandleGroup, type IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import type { PluginService } from '../../plugins/plugin-service'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { PluginApproveConsent, PluginMarketplaceHandlerServices } from './plugin-marketplaces'
import type {
  PluginAutoUpdateState,
  PluginUpdateReviewNotice
} from '../../../shared/plugins/catalog/plugin-update-policy'

const CATALOG_CHANNELS = [
  'plugins:suggestForFileType',
  'plugins:listMarketplaces',
  'plugins:addMarketplace',
  'plugins:removeMarketplace',
  'plugins:refreshMarketplaces',
  'plugins:listMarketplacePlugins',
  'plugins:previewMarketplacePlugin',
  'plugins:installMarketplacePlugin',
  'plugins:previewMarketplaceUpdate',
  'plugins:getRollbackVersion',
  'plugins:rollbackMarketplacePlugin'
] as const

export const PLUGIN_MARKETPLACE_IPC_CHANNELS = [
  ...CATALOG_CHANNELS,
  'plugins:getAutoUpdateState',
  'plugins:takeUpdateReviewNotices',
  'plugins:getInstallCounts'
] as const

export type PluginMarketplaceHandlerServicesSource = {
  load: () => Promise<PluginMarketplaceHandlerServices>
  getAutoUpdateState: () => PluginAutoUpdateState
  takeUpdateReviewNotices: () => Promise<PluginUpdateReviewNotice[]>
  getInstallCounts: () => Promise<Record<string, number>>
}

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
  // Startup reads the existing update state without needing the catalog or installer.
  registrar.handle('plugins:getAutoUpdateState', () => services.getAutoUpdateState())
  registrar.handle('plugins:takeUpdateReviewNotices', () => services.takeUpdateReviewNotices())
  registrar.handle('plugins:getInstallCounts', () => services.getInstallCounts().catch(() => ({})))
  registerLazyIpcHandleGroup(
    CATALOG_CHANNELS,
    async (ipc) => {
      const [{ registerPluginMarketplaceHandlers }, resolvedServices] = await Promise.all([
        import('./plugin-marketplaces'),
        services.load()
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

import { ipcMain } from 'electron'
import { registerLazyIpcHandleGroup } from '../lazy-ipc-handle-group'
import { rendererDocumentLifetime } from '../../window/renderer-document-lifetime'
import type { PluginService } from '../../plugins/plugin-service'
import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import type { PluginApproveConsent, PluginMarketplaceHandlerServices } from './plugin-marketplaces'

const PLUGIN_MARKETPLACE_IPC_CHANNELS = [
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
  'plugins:settleUpdateReviewNotices',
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
  approveConsent: PluginApproveConsent
): void {
  for (const channel of PLUGIN_MARKETPLACE_IPC_CHANNELS) {
    ipcMain.removeHandler(channel)
  }
  const resolveServices =
    typeof services === 'function' ? services : () => Promise.resolve(services)
  ipcMain.removeHandler('plugins:takeUpdateReviewNotices')
  // Capture the document during the invoke, before lazy loading can outlive it.
  ipcMain.handle('plugins:takeUpdateReviewNotices', async ({ sender }, recovery: unknown) => {
    const owner = sender.id
    const document = rendererDocumentLifetime(sender)
    const { reviewNotices } = await resolveServices()
    return reviewNotices?.take(owner, document, recovery === true) ?? []
  })
  registerLazyIpcHandleGroup(PLUGIN_MARKETPLACE_IPC_CHANNELS, async (ipc) => {
    const [{ registerPluginMarketplaceHandlers }, resolvedServices] = await Promise.all([
      import('./plugin-marketplaces'),
      resolveServices()
    ])
    registerPluginMarketplaceHandlers(
      pluginService,
      resolvedServices,
      getSettings,
      approveConsent,
      ipc
    )
  })
}

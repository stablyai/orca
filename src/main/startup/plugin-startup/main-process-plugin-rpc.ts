import type { Store } from '../../persistence/loading-store/store'
import {
  applyPluginConsent,
  applyPluginEnablement
} from '../../plugins/activation/plugin-enablement'
import type { PluginService } from '../../plugins/plugin-service'
import {
  setPluginInstallServicesForRpc,
  setPluginServiceForRpc,
  type PluginCliCatalogsSource
} from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import { withInstalledMarketplaceEligibility } from '../../plugins/catalog/plugin-marketplace-install-eligibility'

/** Headless RPC resolves these too; consent shares the desktop hash-keyed write path. */
export function bindPluginRpcServices(
  store: Store,
  pluginService: PluginService,
  catalogs: PluginCliCatalogsSource
): void {
  // Why lazy: the catalogs load on first use, and the approval write must fence against the live catalog.
  pluginService.options.withMarketplaceApproval = async (pluginKey, write) => {
    const { marketplace } = typeof catalogs === 'function' ? await catalogs() : catalogs
    return withInstalledMarketplaceEligibility(
      marketplace,
      pluginService.options.userDataPath,
      pluginKey,
      write
    )
  }
  setPluginServiceForRpc(pluginService, {
    applyConsent: (request) => applyPluginConsent({ store, pluginService, ...request }),
    applyEnablement: (pluginKey, enabled) =>
      applyPluginEnablement({ store, pluginService, pluginKey, enabled }),
    setPluginSystemEnabled: (pluginSystemEnabled) =>
      store.updateSettings({ pluginSystemEnabled }, { notifyListeners: true }),
    setDevPluginPaths: (devPluginPaths) =>
      store.updateSettings({ devPluginPaths }, { notifyListeners: true }),
    openFrameDevTools: async (pluginKey) => {
      const { openPluginFrameGuestDevTools } =
        await import('../../plugins/panels/guest-isolation/plugin-frame-guest-diagnostics')
      return openPluginFrameGuestDevTools(pluginKey)
    }
  })
  setPluginInstallServicesForRpc({
    pluginService,
    catalogs,
    applyConsent: (request) => applyPluginConsent({ store, pluginService, ...request }),
    store,
    afterUninstall: async (pluginKey) => {
      const { clearPluginFrameStorage } =
        await import('../../plugins/panels/guest-isolation/plugin-frame-guest-sessions')
      return clearPluginFrameStorage(pluginKey)
    }
  })
}

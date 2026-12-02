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

/** Panel and editor frames: only hosts that draw them (the desktop) pass these. */
export type PluginRpcFrameServices = {
  openDevTools: (pluginKey: string) => Promise<number>
  clearStorage: (pluginKey: string) => Promise<void>
}

/** Headless RPC resolves these too; consent shares the desktop hash-keyed write path. */
export function bindPluginRpcServices(
  store: Store,
  pluginService: PluginService,
  catalogs: PluginCliCatalogsSource,
  frames?: PluginRpcFrameServices
): void {
  setPluginServiceForRpc(pluginService, {
    applyConsent: (request) => applyPluginConsent({ store, pluginService, ...request }),
    applyEnablement: (pluginKey, enabled) =>
      applyPluginEnablement({ store, pluginService, pluginKey, enabled }),
    setPluginSystemEnabled: (pluginSystemEnabled) =>
      store.updateSettings({ pluginSystemEnabled }, { notifyListeners: true }),
    setDevPluginPaths: (devPluginPaths) =>
      store.updateSettings({ devPluginPaths }, { notifyListeners: true }),
    ...(frames ? { openFrameDevTools: frames.openDevTools } : {})
  })
  setPluginInstallServicesForRpc({
    pluginService,
    catalogs,
    applyConsent: (request) => applyPluginConsent({ store, pluginService, ...request }),
    store,
    ...(frames ? { afterUninstall: frames.clearStorage } : {})
  })
}

import type { Store } from '../../persistence/loading-store/store'
import {
  applyPluginConsent,
  applyPluginEnablement
} from '../../plugins/activation/plugin-enablement'
import type { PluginService } from '../../plugins/plugin-service'
import {
  setPluginInstallServicesForRpc,
  setPluginServiceForRpc,
  type PluginServiceRpcWrites,
  type PluginCliCatalogsSource
} from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'

export type PluginRpcHost = {
  openFrameDevTools?: PluginServiceRpcWrites['openFrameDevTools']
  loadFrameStorageClear: () => Promise<(pluginKey: string) => Promise<void>>
  flushPluginSettings?: () => Promise<void>
}

/** Headless RPC resolves these too; consent shares the desktop hash-keyed write path. */
export function bindPluginRpcServices(
  store: Store,
  pluginService: PluginService,
  catalogs: PluginCliCatalogsSource,
  host: PluginRpcHost
): void {
  const persist = (write: Promise<void>) =>
    host.flushPluginSettings ? write.then(host.flushPluginSettings) : write
  const applyConsent: PluginServiceRpcWrites['applyConsent'] = (request) =>
    persist(applyPluginConsent({ store, pluginService, ...request }))
  setPluginServiceForRpc(pluginService, {
    applyConsent,
    applyEnablement: (pluginKey, enabled) =>
      persist(applyPluginEnablement({ store, pluginService, pluginKey, enabled })),
    setPluginSystemEnabled: (pluginSystemEnabled) =>
      store.updateSettings({ pluginSystemEnabled }, { notifyListeners: true }),
    setDevPluginPaths: (devPluginPaths) =>
      store.updateSettings({ devPluginPaths }, { notifyListeners: true }),
    openFrameDevTools: host.openFrameDevTools
  })
  setPluginInstallServicesForRpc({
    pluginService,
    catalogs,
    applyConsent,
    store,
    afterUninstall: async (pluginKey) => {
      const clearPluginFrameStorage = await host.loadFrameStorageClear()
      return persist(clearPluginFrameStorage(pluginKey))
    }
  })
}

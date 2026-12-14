import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../../plugins/plugin-service'
import {
  setPluginInstallServicesForRpc,
  setPluginServiceForRpc,
  type PluginCliCatalogsSource
} from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import { bindPluginRpcServices } from './main-process-plugin-rpc'
import { bindDesktopPluginNotices } from './desktop-plugin-notices'

/**
 * Safe mode: the service discovers nothing, so no plugin code or contribution loads. Everything
 * that reconciles saved state against discovered plugins (bundled publishing, team installs,
 * updates, MCP server sync, automation ownership, hooks) stays unbound, so nothing reads the empty
 * list as plugins gone and the next normal start finds every choice as it was.
 */
export function startPluginServiceInSafeMode(input: {
  store: Store
  pluginService: PluginService
  catalogs: PluginCliCatalogsSource
  registerRollback: (undo: () => void) => void
  isDisposed: () => boolean
  runRollbacks: () => void
}): void {
  const { store, pluginService, catalogs, registerRollback } = input
  console.warn('[plugins] safe mode: plugins are off for this session')
  registerRollback(() => {
    setPluginServiceForRpc(null)
    setPluginInstallServicesForRpc(null)
  })
  // Why still bound: clients and the CLI get an empty plugin list instead of a missing handler.
  bindPluginRpcServices(store, pluginService, catalogs)
  bindDesktopPluginNotices(pluginService, store)
  if (input.isDisposed()) {
    input.runRollbacks()
    return
  }
  void pluginService
    .initialize()
    .catch((error) => console.warn('[plugins] failed to initialize plugin service:', error))
}

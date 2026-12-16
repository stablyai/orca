import type { DesktopCore } from '../../core-desktop/desktop-core'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginCliCatalogsSource } from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import { bindPluginRpcServices } from './main-process-plugin-rpc'
import { bindDesktopPluginNotices } from './desktop-plugin-notices'

/**
 * Safe mode: the service discovers nothing, so no plugin code or contribution loads. Everything
 * that reconciles saved state against discovered plugins (bundled publishing, team installs,
 * updates, MCP server sync, automation ownership, hooks) stays unbound, so nothing reads the empty
 * list as plugins gone and the next normal start finds every choice as it was.
 */
export function startPluginServiceInSafeMode(
  core: DesktopCore,
  store: Store,
  catalogs: PluginCliCatalogsSource,
  options: { isDisposed?: () => boolean } | undefined,
  runRollbacks: () => void
): void {
  const pluginService = core.pluginService
  if (!pluginService) {
    return
  }
  console.warn('[plugins] safe mode: plugins are off for this session')
  core.stopTeamPluginPolicy?.()
  // Why still bound: clients and the CLI get an empty plugin list instead of a missing handler.
  // An aborted start clears these slots in disposeAbortedPluginInitialization.
  bindPluginRpcServices(store, pluginService, catalogs)
  bindDesktopPluginNotices(pluginService, store)
  if (options?.isDisposed?.()) {
    runRollbacks()
    return
  }
  void pluginService
    .initialize()
    .catch((error) => console.warn('[plugins] failed to initialize plugin service:', error))
}

import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../../plugins/plugin-service'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'

export function watchDesktopCommands(
  service: PluginService,
  store: Store,
  current: () => boolean
): () => void {
  if (process.platform !== 'darwin' || isBackgroundLaunch()) {
    return () => {}
  }
  let stopped = false
  const stop = service.onChanged(({ contentPacksChanged }) => {
    if (
      !contentPacksChanged ||
      !service
        .getDiscovered()
        .some(
          (plugin) =>
            'manifest' in plugin &&
            plugin.manifest.capabilities.some((c) => c.kind.startsWith('desktop:')) &&
            service.isApprovedPlugin(plugin)
        )
    ) {
      return
    }
    stop()
    void import('../../plugins/desktop/plugin-desktop-commands')
      .then(({ DesktopCommands }) => {
        if (!stopped && current()) {
          service.desktopCommands = new DesktopCommands(service, store)
        }
      })
      .catch(() => console.warn('[plugins] desktop commands unavailable'))
  })
  return () => {
    stopped = true
    stop()
    service.desktopCommands?.dispose()
  }
}

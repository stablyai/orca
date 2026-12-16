import { app, nativeImage, type BrowserWindow } from 'electron'
import { setPluginViewForRpc } from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import type { PluginService } from '../plugin-service'
import {
  livePluginFrameGuests,
  setPluginFrameGuestLogSink
} from '../panels/guest-isolation/plugin-frame-guest-diagnostics'
import { setPluginHostRendererRequest } from './plugin-host-renderer-actions'
import { requestPluginViewFromRenderer } from './plugin-view-renderer-relay'
import { pluginCallerWindow } from '../panels/desktop-actions/plugin-frame-desktop-services'
import { isPluginShotWindowShown } from './plugin-shot-policy'

const HOST_ACTION_TIMEOUT_MS = 10_000

/** Guest console lines into plugin logs, and `plugins.open` / `plugins.shot` for the desktop
 *  app; a headless serve leaves open and shot refusing. */
export function bindPluginDesktopViews(
  serveMode: boolean,
  service: PluginService,
  getMainWindow: () => BrowserWindow | null
): void {
  setPluginFrameGuestLogSink((pluginKey) => service.captureLog(pluginKey))
  if (serveMode) {
    setPluginViewForRpc(null)
    setPluginHostRendererRequest(null)
    return
  }
  // editor.open and commands.run go to the main window; panel.toast goes to the calling panel's
  // window, and never falls back when that window is gone.
  setPluginHostRendererRequest((body, target) => {
    const window =
      body.kind === 'panel-toast'
        ? pluginCallerWindow(target?.callerWebContentsId)
        : getMainWindow()
    if (!window || (body.kind === 'panel-toast' && !isPluginShotWindowShown(window))) {
      return null
    }
    return !window.isDestroyed()
      ? requestPluginViewFromRenderer(window.webContents, body, HOST_ACTION_TIMEOUT_MS)
      : null
  })
  setPluginViewForRpc(async () => {
    const [{ createPluginViewDesktop }, { isPluginShotWindowShown }, { listPluginsForClients }] =
      await Promise.all([
        import('./plugin-view-desktop'),
        import('./plugin-shot-policy'),
        import('../discovery/plugin-client-list')
      ])
    return createPluginViewDesktop({
      rendererContents: () => {
        const window = getMainWindow()
        return window && !window.isDestroyed() ? window.webContents : null
      },
      windowShown: () => {
        const window = getMainWindow()
        return window !== null && isPluginShotWindowShown(window)
      },
      source: {
        list: () => listPluginsForClients(service),
        findValidPlugin: (pluginKey) => service.findValidPlugin(pluginKey)
      },
      logsSince: (pluginKey, cursor) => service.getLogsSince(pluginKey, cursor),
      guestsOf: livePluginFrameGuests,
      imageFromBitmap: (bitmap, size) => nativeImage.createFromBitmap(bitmap, size),
      shotScratchRoot: () => app.getPath('temp')
    })
  })
}

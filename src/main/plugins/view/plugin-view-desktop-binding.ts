import { app, ipcMain, nativeImage, type BrowserWindow } from 'electron'
import { setPluginViewForRpc } from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import type { PluginService } from '../plugin-service'
import {
  livePluginFrameGuests,
  setPluginFrameGuestLogSink
} from '../panels/guest-isolation/plugin-frame-guest-diagnostics'
import { PLUGIN_VIEW_CONFIRM_CHANNEL } from '../../../shared/plugins/view/plugin-view-protocol'
import { setPluginHostRendererRequest } from './plugin-host-renderer-actions'
import {
  confirmPluginViewRequest,
  requestPluginViewFromRenderer
} from './plugin-view-renderer-relay'

const HOST_ACTION_TIMEOUT_MS = 10_000

/** Re-register safe: a test or a second startup must not leave two handlers on the channel. */
function bindPluginViewConfirmHandler(getMainWindow: () => BrowserWindow | null): void {
  ipcMain.removeHandler(PLUGIN_VIEW_CONFIRM_CHANNEL)
  ipcMain.handle(PLUGIN_VIEW_CONFIRM_CHANNEL, (event, requestId: unknown) => {
    const window = getMainWindow()
    if (
      typeof requestId !== 'string' ||
      window === null ||
      window.isDestroyed() ||
      event.sender !== window.webContents
    ) {
      return { active: false, reason: 'expired' }
    }
    return confirmPluginViewRequest(requestId)
  })
}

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
  // The one main window, so a worker's editor.open and commands.run always reach the same one.
  setPluginHostRendererRequest((body, options) => {
    const window = getMainWindow()
    return window && !window.isDestroyed()
      ? requestPluginViewFromRenderer(window.webContents, body, HOST_ACTION_TIMEOUT_MS, options)
      : null
  })
  bindPluginViewConfirmHandler(getMainWindow)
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

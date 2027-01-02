import { app, nativeImage, type BrowserWindow } from 'electron'
import type { PluginViewRequestBody } from '#shared/plugins/view/plugin-view-protocol'
import { pluginHostWindowKey, pluginEditorWindowKey } from './plugin-host-window-key'
import type { PluginViewDesktopDeps } from './plugin-view-desktop'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { appWindowByKey, isAppWindowRendererCrashed } from '../../window/app-window-registry'
import { safelyRevealWindow } from '../../window/activation/focus-existing-window'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { setPluginViewForRpc } from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import type { PluginService } from '../plugin-service'
import {
  livePluginFrameGuests,
  setPluginFrameGuestLogSink
} from '../panels/guest-isolation/plugin-frame-guest-diagnostics'
import { setPluginHostRendererRequest } from './plugin-host-renderer-actions'
import { requestPluginViewFromRenderer } from './plugin-view-renderer-relay'

export function pluginWindowContents(key: string = MAIN_WINDOW_KEY, reveal = false) {
  const entry = appWindowByKey(key)
  if (!entry || entry.trust !== 'full' || isAppWindowRendererCrashed(entry)) {
    throw new Error('Orca cannot reach the owning window.')
  }
  if (reveal && key !== MAIN_WINDOW_KEY) {
    safelyRevealWindow(entry.window)
  }
  return entry.window.webContents
}

const HOST_ACTION_TIMEOUT_MS = 10_000

export function requestPluginHostAction(
  key: string,
  body: PluginViewRequestBody,
  timeoutMs = HOST_ACTION_TIMEOUT_MS,
  signal?: AbortSignal
) {
  return requestPluginViewFromRenderer(
    pluginWindowContents(key, body.kind === 'open-folder-workspace'),
    body,
    timeoutMs,
    signal
  )
}

/** Guest console lines into plugin logs, and `plugins.open` / `plugins.shot` for the desktop
 *  app; a headless serve leaves open and shot refusing. */
export function bindPluginDesktopViews(
  serveMode: boolean,
  service: PluginService,
  getMainWindow: () => BrowserWindow | null,
  runtime: OrcaRuntimeService
): void {
  setPluginFrameGuestLogSink((pluginKey) => service.captureLog(pluginKey))
  if (serveMode) {
    setPluginViewForRpc(null)
    setPluginHostRendererRequest(null)
    return
  }
  setPluginHostRendererRequest(async (body, _pluginKey, scope, timeoutMs, signal) => {
    scope.assertActive()
    const activeSignal = signal ?? scope.signal
    activeSignal?.throwIfAborted()
    const key = pluginHostWindowKey(runtime, body)
    const reply = await requestPluginHostAction(key, body, timeoutMs, activeSignal)
    scope.assertActive()
    activeSignal?.throwIfAborted()
    return reply
  })
  setPluginViewForRpc(async () => {
    const { listPluginsForClients } = await import('../discovery/plugin-client-list')
    return loadPluginViewDesktop(getMainWindow, {
      editorContents: async (filePath, alias) =>
        pluginWindowContents(pluginEditorWindowKey(runtime, filePath, alias), true),
      source: {
        list: () => listPluginsForClients(service),
        findValidPlugin: (pluginKey) => service.findValidPlugin(pluginKey)
      },
      logsSince: (pluginKey, cursor) => service.getLogsSince(pluginKey, cursor)
    })
  })
}

export async function loadPluginViewDesktop(
  getMainWindow: () => BrowserWindow | null,
  deps: Pick<
    PluginViewDesktopDeps,
    'source' | 'editorContents' | 'logsSince' | 'assertActive' | 'bindGuest'
  >
) {
  const [{ createPluginViewDesktop }, { isPluginShotWindowShown }] = await Promise.all([
    import('./plugin-view-desktop'),
    import('./plugin-shot-policy')
  ])
  return createPluginViewDesktop({
    ...deps,
    rendererContents: () => {
      const window = getMainWindow()
      return window && !window.isDestroyed() ? window.webContents : null
    },
    windowShown: () => {
      const window = getMainWindow()
      return window !== null && isPluginShotWindowShown(window)
    },
    guestsOf: deps.bindGuest
      ? (key) =>
          livePluginFrameGuests(key).filter(
            (guest) => guest.hostWebContents === getMainWindow()?.webContents
          )
      : livePluginFrameGuests,
    imageFromBitmap: (bitmap, size) => nativeImage.createFromBitmap(bitmap, size),
    shotScratchRoot: () => app.getPath('temp')
  })
}

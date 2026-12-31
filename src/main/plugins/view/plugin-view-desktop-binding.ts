import { app, nativeImage, type BrowserWindow } from 'electron'
import type { PluginViewRequestBody } from '#shared/plugins/view/plugin-view-protocol'
import { pluginHostWindowKey } from './plugin-host-window-key'
import { relativePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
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

function pluginWindowContents(key: string = MAIN_WINDOW_KEY, reveal = false) {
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

export function requestPluginHostAction(key: string, body: PluginViewRequestBody) {
  return requestPluginViewFromRenderer(
    pluginWindowContents(key, body.kind === 'open-folder-workspace'),
    body,
    HOST_ACTION_TIMEOUT_MS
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
  const ownership = runtime.parts.window.windowOwnership
  setPluginHostRendererRequest(async (body) => {
    const key = pluginHostWindowKey(runtime, body)
    return requestPluginHostAction(key, body)
  })
  setPluginViewForRpc(async () => {
    const [{ createPluginViewDesktop }, { isPluginShotWindowShown }, { listPluginsForClients }] =
      await Promise.all([
        import('./plugin-view-desktop'),
        import('./plugin-shot-policy'),
        import('../discovery/plugin-client-list')
      ])
    return createPluginViewDesktop({
      editorContents: async (filePath, alias) => {
        if (!ownership.hasNonMainOwners()) {
          return pluginWindowContents()
        }
        const target = runtime.parts.catalog.peekPublishedWorkspaceFileTarget({
          absolutePath: filePath,
          executionHostId: 'local',
          alias
        })
        if (target === null) {
          return pluginWindowContents()
        }
        if (target === undefined) {
          throw new Error('Orca cannot resolve the workspace for this file.')
        }
        const ws = runtime.parts.catalog.resolveWorkspaceIdentity(
          target.worktree.id,
          target.executionHostId
        )
        const path =
          alias && relativePathInsideRoot(target.worktree.path, filePath) === null
            ? alias
            : filePath
        return pluginWindowContents(ownership.groups.ownerOfFile(ws, { filePath: path }), true)
      },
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

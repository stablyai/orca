import { app, ipcMain, nativeImage, type BrowserWindow } from 'electron'
import { z } from 'zod'
import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../shared/execution-host/execution-host'
import {
  PLUGIN_ACTIVE_EDITOR_CHANNEL,
  PLUGIN_EDITOR_SAVE_ACTIVE_CHANNEL,
  type PluginEditorSnapshot
} from '../../../shared/plugins/view/plugin-view-protocol'
import { pluginActiveEditorSchema } from '../../../shared/plugins/workers/plugin-host-api-workspace-context'
import { addFanoutListeners } from '../../runtime/events/event-listener-fanout'
import { setPluginViewForRpc } from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import type { PluginService } from '../plugin-service'
import {
  livePluginFrameGuests,
  setPluginFrameGuestLogSink
} from '../panels/guest-isolation/plugin-frame-guest-diagnostics'
import { setPluginHostRendererRequest } from './plugin-host-renderer-actions'
import {
  isPluginEditorSaveActive,
  requestPluginViewFromRenderer
} from './plugin-view-renderer-relay'

const HOST_ACTION_TIMEOUT_MS = 10_000

function bindActiveEditor(getMainWindow: () => BrowserWindow | null) {
  const schema = z.strictObject({
    worktreeId: z.string().min(1),
    executionHostId: z.custom<ExecutionHostId>(
      (id) => typeof id === 'string' && parseExecutionHostId(id)?.id === id
    ),
    root: z.string().min(1),
    tabId: z.string().min(1),
    editor: pluginActiveEditorSchema
  })
  let current: PluginEditorSnapshot | null = null
  let stop: (() => void) | undefined
  const listeners = new Set<() => void>()
  const publish = (next: PluginEditorSnapshot | null) => {
    current = next
    for (const listener of listeners) {
      listener()
    }
  }
  ipcMain.on(PLUGIN_ACTIVE_EDITOR_CHANNEL, (event, raw: unknown) => {
    const window = getMainWindow()
    if (
      !window ||
      window.isDestroyed() ||
      event.sender !== window.webContents ||
      event.senderFrame !== event.sender.mainFrame
    ) {
      return
    }
    stop ??= addFanoutListeners(
      event.sender,
      ['destroyed', 'render-process-gone', 'did-navigate'],
      () => {
        stop?.()
        stop = undefined
        publish(null)
      }
    )
    publish(raw === null ? null : (schema.safeParse(raw).data ?? null))
  })
  return {
    read: () => current,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
}

/** Guest console lines into plugin logs, and `plugins.open` / `plugins.shot` for the desktop
 *  app; a headless serve leaves open and shot refusing. */
export function bindPluginDesktopViews(
  serveMode: boolean,
  service: PluginService,
  getMainWindow: () => BrowserWindow | null
): ReturnType<typeof bindActiveEditor> | undefined {
  setPluginFrameGuestLogSink((pluginKey) => service.captureLog(pluginKey))
  if (serveMode) {
    setPluginViewForRpc(null)
    setPluginHostRendererRequest(null)
    return
  }
  ipcMain.handle(
    PLUGIN_EDITOR_SAVE_ACTIVE_CHANNEL,
    (event, requestId: unknown) =>
      typeof requestId === 'string' &&
      event.senderFrame === event.sender.mainFrame &&
      isPluginEditorSaveActive(event.sender, requestId)
  )
  // The one main window, so a worker's editor.open and commands.run always reach the same one.
  setPluginHostRendererRequest((body, scope) => {
    const window = getMainWindow()
    return window && !window.isDestroyed()
      ? requestPluginViewFromRenderer(window.webContents, body, HOST_ACTION_TIMEOUT_MS, scope)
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
  return bindActiveEditor(getMainWindow)
}

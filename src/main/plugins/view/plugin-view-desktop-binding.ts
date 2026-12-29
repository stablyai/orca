import { app, nativeImage, type BrowserWindow } from 'electron'
import { posix, win32 } from 'node:path'
import { relativePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { appWindowByKey, isAppWindowRendererCrashed } from '../../window/app-window-registry'
import { safelyRevealWindow } from '../../window/activation/focus-existing-window'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { setPluginViewForRpc } from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import type { PluginService } from '../plugin-service'
import {
  livePluginFrameGuests,
  setPluginFrameGuestLogSink
} from '../panels/guest-isolation/plugin-frame-guest-diagnostics'
import { structuredAgentSessionTabId } from '../../../shared/agent-session/view/structured-agent-session-projection'
import { setPluginHostRendererRequest } from './plugin-host-renderer-actions'
import { PLUGIN_OPEN_CHAT_TIMEOUT_MS } from '../../../shared/plugins/view/plugin-view-protocol'
import { requestPluginViewFromRenderer } from './plugin-view-renderer-relay'

const HOST_ACTION_TIMEOUT_MS = 10_000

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
  function contents(key: string = MAIN_WINDOW_KEY, reveal = false) {
    const entry = appWindowByKey(key)
    if (!entry || entry.trust !== 'full' || isAppWindowRendererCrashed(entry)) {
      throw new Error('Orca cannot reach the owning window.')
    }
    if (reveal && key !== MAIN_WINDOW_KEY) {
      safelyRevealWindow(entry.window)
    }
    return entry.window.webContents
  }
  setPluginHostRendererRequest(async (body) => {
    let key: string = MAIN_WINDOW_KEY
    if (ownership.hasNonMainOwners()) {
      if (body.kind === 'open-folder-workspace') {
        key = ownership.ownerOf(
          runtime.parts.catalog.resolveWorkspaceIdentity(folderWorkspaceKey(body.folderWorkspaceId))
        )
      } else if (body.kind === 'open-chat') {
        // A listed id (`identity:...`) and a folder on a paired host name their window's workspace only
        // through the catalog; one it doesn't list keeps its plain id.
        const { workspaceId } = body
        const { catalog } = runtime.parts
        const listed = catalog.peekPublishedWorkspaceFileTarget({ workspaceId, relativePath: '' })
        let [id, hostId] = [listed?.worktree.id, listed?.executionHostId]
        if (listed === undefined && workspaceId.startsWith('identity:')) {
          // No list is published right now, and this id names nothing without one.
          const found = await catalog.showManagedWorktree(workspaceId).catch(() => null)
          ;[id, hostId] = [found?.id, found?.hostId]
        }
        key = ownership.groups.ownerOfTab(
          catalog.resolveWorkspaceIdentity(id ?? workspaceId, hostId),
          structuredAgentSessionTabId(body.sessionId)
        )
      } else if (body.kind === 'open-file') {
        const target = runtime.parts.catalog.peekPublishedWorkspaceFileTarget({
          workspaceId: body.worktreeId,
          relativePath: body.relativePath
        })
        if (!target) {
          throw new Error('Orca cannot resolve the workspace for this file.')
        }
        const { worktree, executionHostId } = target
        const path = worktree.path.includes('\\') && !worktree.path.includes('/') ? win32 : posix
        const filePath = path.join(worktree.path, ...body.relativePath.split(/[\\/]/))
        const ws = runtime.parts.catalog.resolveWorkspaceIdentity(worktree.id, executionHostId)
        key = ownership.groups.ownerOfFile(ws, { filePath })
      }
    }
    return requestPluginViewFromRenderer(
      contents(key, body.kind === 'open-folder-workspace' || body.kind === 'open-chat'),
      body,
      body.kind === 'open-chat' ? PLUGIN_OPEN_CHAT_TIMEOUT_MS : HOST_ACTION_TIMEOUT_MS
    )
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
          return contents()
        }
        const target = runtime.parts.catalog.peekPublishedWorkspaceFileTarget({
          absolutePath: filePath,
          executionHostId: 'local',
          alias
        })
        if (target === null) {
          return contents()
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
        return contents(ownership.groups.ownerOfFile(ws, { filePath: path }), true)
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

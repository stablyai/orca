import { app, nativeImage, type BrowserWindow } from 'electron'
import { posix, win32 } from 'node:path'
import type { ExecutionHostId } from '../../../shared/execution-host/execution-host'
import { relativePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import { PLUGIN_VIEW_REROUTE_WORKSPACE_CODE } from '../../../shared/plugins/view/plugin-view-protocol'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { appWindowByKey, isAppWindowRendererCrashed } from '../../window/app-window-registry'
import { safelyRevealWindow } from '../../window/activation/focus-existing-window'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../shared/workspace/identity/workspace-scope'
import { setPluginViewForRpc } from '../../runtime/rpc/methods/plugins/plugin-rpc-slots'
import type { PluginService } from '../plugin-service'
import {
  livePluginFrameGuests,
  setPluginFrameGuestLogSink
} from '../panels/guest-isolation/plugin-frame-guest-diagnostics'
import { setPluginHostRendererRequest } from './plugin-host-renderer-actions'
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
  const ownership = runtime.windowOwnership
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
  function ownerOfWorkspace(workspaceId: string, hostId?: string): string {
    const hostHint = (hostId as ExecutionHostId | undefined) ?? null
    if (parseWorkspaceKey(workspaceId)?.type === 'folder') {
      return ownership.ownerOf(runtime.resolveWorkspaceIdentity(workspaceId, hostHint))
    }
    if (workspaceId.startsWith('identity:')) {
      const target = runtime.peekPublishedWorkspaceFileTarget({
        workspaceId,
        relativePath: '.'
      })
      if (target) {
        return ownership.ownerOf(
          runtime.resolveWorkspaceIdentity(target.worktree.id, target.executionHostId)
        )
      }
    }
    return ownership.ownerOf(runtime.resolveWorkspaceIdentity(workspaceId, hostHint))
  }
  setPluginHostRendererRequest(async (body, signal) => {
    let key: string = MAIN_WINDOW_KEY
    if (ownership.hasNonMainOwners()) {
      if (body.kind === 'open-folder-workspace') {
        key = ownerOfWorkspace(folderWorkspaceKey(body.folderWorkspaceId))
      } else if (
        body.kind === 'open-bot-item' &&
        body.workspaceId &&
        parseWorkspaceKey(body.workspaceId)?.type === 'folder'
      ) {
        key = ownerOfWorkspace(body.workspaceId, body.hostId)
      } else if (body.kind === 'reveal-sidebar' && body.workspaceId) {
        key = ownerOfWorkspace(body.workspaceId)
      } else if (body.kind === 'open-file') {
        const target = runtime.peekPublishedWorkspaceFileTarget({
          workspaceId: body.worktreeId,
          relativePath: body.relativePath
        })
        if (!target) {
          throw new Error('Orca cannot resolve the workspace for this file.')
        }
        const { worktree, executionHostId } = target
        const path = worktree.path.includes('\\') && !worktree.path.includes('/') ? win32 : posix
        const filePath = path.join(worktree.path, ...body.relativePath.split(/[\\/]/))
        const ws = runtime.resolveWorkspaceIdentity(worktree.id, executionHostId)
        key = ownership.groups.ownerOfFile(ws, { filePath })
      }
    }
    const reveal = body.kind === 'open-folder-workspace' || body.kind === 'open-bot-item'
    const reply = await requestPluginViewFromRenderer(
      contents(key, reveal),
      body,
      HOST_ACTION_TIMEOUT_MS,
      signal
    )
    if (
      body.kind === 'open-bot-item' &&
      !reply.ok &&
      reply.code === PLUGIN_VIEW_REROUTE_WORKSPACE_CODE &&
      reply.reroute &&
      ownership.hasNonMainOwners()
    ) {
      const nextKey = ownerOfWorkspace(reply.reroute.workspaceId, reply.reroute.hostId)
      if (nextKey !== key) {
        return requestPluginViewFromRenderer(
          contents(nextKey, true),
          {
            ...body,
            workspaceId: reply.reroute.workspaceId,
            ...(reply.reroute.hostId ? { hostId: reply.reroute.hostId } : {})
          },
          HOST_ACTION_TIMEOUT_MS,
          signal
        )
      }
    }
    return reply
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
        const target = runtime.peekPublishedWorkspaceFileTarget({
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
        const ws = runtime.resolveWorkspaceIdentity(target.worktree.id, target.executionHostId)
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

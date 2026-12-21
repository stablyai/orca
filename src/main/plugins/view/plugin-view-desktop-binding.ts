import { app, nativeImage, type BrowserWindow } from 'electron'
import { posix, win32 } from 'node:path'
import { relativePathInsideRoot } from '../../../shared/file-access/cross-platform-path'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { PLUGIN_WORKSPACE_TERMINAL_LIMIT } from '../../../shared/plugins/workers/plugin-host-api-workspace-context'
import type { TerminalJumpList } from '../../../shared/plugins/workers/plugin-host-api-terminal-methods'
import { isBackgroundLaunch } from '../../window/activation/foreground-activation-policy'
import {
  fullAppWindows,
  appWindowByKey,
  isAppWindowRendererCrashed
} from '../../window/app-window-registry'
import { safelyRevealWindow } from '../../window/activation/focus-existing-window'
import { MAIN_WINDOW_KEY } from '../../../shared/window-ownership/window-claims'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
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
  let jumpOwners = new Map<string, string>()
  let jumpSequence = 0
  setPluginHostRendererRequest(async (body) => {
    if (body.kind === 'list-terminal-jump-targets') {
      const windows = fullAppWindows().filter((entry) => !isAppWindowRendererCrashed(entry))
      if (!windows.length) {
        throw new Error('No desktop window available')
      }
      const replies = await Promise.all(
        windows.map(async (entry) => ({
          key: entry.windowKey,
          reply: await requestPluginViewFromRenderer(
            entry.window.webContents,
            body,
            HOST_ACTION_TIMEOUT_MS
          )
        }))
      )
      const list: TerminalJumpList = { targets: [], truncated: false }
      const owners = new Map<string, string>()
      for (const { key, reply } of replies) {
        if (!reply.ok || !reply.terminalJumpList) {
          throw new Error('Cannot list desktop terminals')
        }
        list.truncated ||= reply.terminalJumpList.truncated
        for (const target of reply.terminalJumpList.targets) {
          if (list.targets.length === PLUGIN_WORKSPACE_TERMINAL_LIMIT) {
            list.truncated = true
            break
          }
          if (owners.has(target.targetId)) {
            throw new Error('Ambiguous terminal jump target')
          }
          owners.set(target.targetId, key)
          list.targets.push(target)
        }
      }
      jumpOwners = owners
      return { requestId: '', ok: true, terminalJumpList: list }
    }
    if (body.kind === 'jump-to-terminal') {
      const owner = jumpOwners.get(body.targetId)
      if (!owner) {
        return { requestId: '', ok: true, accepted: false }
      }
      const sequence = ++jumpSequence
      const sender = contents(owner)
      const reply = await requestPluginViewFromRenderer(sender, body, HOST_ACTION_TIMEOUT_MS)
      const entry = appWindowByKey(owner)
      if (sequence !== jumpSequence || entry?.window.webContents !== sender) {
        return { requestId: reply.requestId, ok: true, accepted: false }
      }
      if (reply.ok && reply.accepted && !isBackgroundLaunch()) {
        safelyRevealWindow(entry.window)
      }
      return reply
    }
    let key: string = MAIN_WINDOW_KEY
    if (ownership.hasNonMainOwners()) {
      if (body.kind === 'open-folder-workspace') {
        key = ownership.ownerOf(
          runtime.resolveWorkspaceIdentity(folderWorkspaceKey(body.folderWorkspaceId))
        )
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
    return requestPluginViewFromRenderer(
      contents(key, body.kind === 'open-folder-workspace'),
      body,
      HOST_ACTION_TIMEOUT_MS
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

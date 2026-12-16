import {
  PLUGIN_VIEW_OWNED_ELSEWHERE_CODE,
  PLUGIN_VIEW_NOT_LOCAL_CODE,
  PLUGIN_VIEW_NO_WORKSPACE_CODE,
  type PluginViewReply,
  type PluginViewRequestBody
} from '../../../shared/plugins/view/plugin-view-protocol'
import type { PluginCommandAliasActionId } from '../../../shared/plugins/contributions/plugin-command-actions'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'

/** What a worker's `editor.open` and `commands.run` ask of Orca's window. */
export type PluginHostRendererActions = {
  openFile(worktreeId: string, relativePath: string): Promise<void>
  runAction(action: PluginCommandAliasActionId): Promise<void>
  openFolderWorkspace(folderWorkspaceId: string): Promise<void>
  /** False when this machine does not run the workspace, which the runtime navigates instead. */
  openLocalWorkspace(workspaceId: string): Promise<boolean>
}

/** Sends one request to the main window's renderer; null when there is no window to ask. */
export type PluginHostRendererRequest = (
  body: PluginViewRequestBody
) => Promise<PluginViewReply> | null

// Set by the desktop app's view binding (Electron stays out of this module); null in headless serve.
let request: PluginHostRendererRequest | null = null

export function setPluginHostRendererRequest(next: PluginHostRendererRequest | null): void {
  request = next
}

async function ask(body: PluginViewRequestBody): Promise<void> {
  const pending = request?.(body) ?? null
  if (!pending) {
    throw new PluginHostCallError('unavailable', 'Orca has no window open to do this in')
  }
  const reply = await pending.catch((error: unknown) => {
    throw new PluginHostCallError(
      'unavailable',
      error instanceof Error ? error.message : String(error)
    )
  })
  if (!reply.ok) {
    const unavailable =
      reply.code === PLUGIN_VIEW_NO_WORKSPACE_CODE || reply.code === 'action_unavailable'
    throw new PluginHostCallError(unavailable ? 'unavailable' : 'action_failed', reply.message)
  }
}

/** `not_local` asks the caller to navigate through the runtime; a missing window says the same. */
async function askLocal(body: PluginViewRequestBody): Promise<boolean> {
  const pending = request?.(body) ?? null
  if (!pending) {
    // Why false: no window to ask, so the runtime's own activation is still the caller's to try.
    // macOS keeps running after its last window closes, and headless serve never binds one.
    return false
  }
  const reply = await pending.catch((error: unknown) => {
    throw new PluginHostCallError(
      'unavailable',
      error instanceof Error ? error.message : String(error)
    )
  })
  if (reply.ok) {
    return true
  }
  if (reply.code === PLUGIN_VIEW_NOT_LOCAL_CODE) {
    return false
  }
  // Why a failure: the owner window was asked, but it drops a local activation while a remote
  // runtime environment is active, so this call cannot claim the workspace is on screen.
  if (reply.code === PLUGIN_VIEW_OWNED_ELSEWHERE_CODE) {
    throw new PluginHostCallError('action_failed', reply.message)
  }
  const unavailable =
    reply.code === PLUGIN_VIEW_NO_WORKSPACE_CODE || reply.code === 'action_unavailable'
  throw new PluginHostCallError(unavailable ? 'unavailable' : 'action_failed', reply.message)
}

export function getPluginHostRendererActions(): PluginHostRendererActions | null {
  return request
    ? {
        openFile: (worktreeId, relativePath) =>
          ask({ kind: 'open-file', worktreeId, relativePath }),
        runAction: (action) => ask({ kind: 'run-action', action }),
        openFolderWorkspace: (folderWorkspaceId) =>
          ask({ kind: 'open-folder-workspace', folderWorkspaceId }),
        openLocalWorkspace: (workspaceId) => askLocal({ kind: 'open-workspace', workspaceId })
      }
    : null
}

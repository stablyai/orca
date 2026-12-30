import {
  PLUGIN_VIEW_NO_WORKSPACE_CODE,
  type PluginViewReply,
  type PluginViewWslHost,
  type PluginViewRequestBody
} from '../../../shared/plugins/view/plugin-view-protocol'
import type { PluginCommandAliasActionId } from '../../../shared/plugins/contributions/plugin-command-actions'
import { errorMessage } from '../../../shared/errors/error-message'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'

type WslHosts = readonly PluginViewWslHost[] | null
const RENDERER_REPLY_GRACE_MS = 500

/** What a worker's `editor.open` and `commands.run` ask of Orca's window. */
export type PluginHostRendererActions = {
  openFile(worktreeId: string, relativePath: string, wslHosts: WslHosts): Promise<void>
  runAction(action: PluginCommandAliasActionId): Promise<void>
  openFolderWorkspace(folderWorkspaceId: string, wslHosts: WslHosts): Promise<void>
  waitForWslHostWorkspace(workspaceId: string, wslHosts: WslHosts, timeoutMs: number): Promise<void>
  openWslHostWorkspace(workspaceId: string, wslHosts: WslHosts): Promise<void>
}

/** Sends one request to the main window's renderer; null when there is no window to ask. */
export type PluginHostRendererRequest = (
  body: PluginViewRequestBody,
  timeoutMs?: number
) => Promise<PluginViewReply> | null

// Set by the desktop app's view binding (Electron stays out of this module); null in headless serve.
let request: PluginHostRendererRequest | null = null

export function setPluginHostRendererRequest(next: PluginHostRendererRequest | null): void {
  request = next
}

async function ask(body: PluginViewRequestBody, timeoutMs?: number): Promise<void> {
  const pending = request?.(body, timeoutMs) ?? null
  if (!pending) {
    throw new PluginHostCallError('unavailable', 'Orca has no window open to do this in')
  }
  const reply = await pending.catch((error: unknown) => {
    throw new PluginHostCallError('unavailable', errorMessage(error))
  })
  if (!reply.ok) {
    const unavailable =
      reply.code === PLUGIN_VIEW_NO_WORKSPACE_CODE ||
      reply.code === 'workspace_not_found' ||
      reply.code === 'action_unavailable'
    throw new PluginHostCallError(unavailable ? 'unavailable' : 'action_failed', reply.message)
  }
}

export function getPluginHostRendererActions(): PluginHostRendererActions | null {
  return request
    ? {
        openFile: (worktreeId, relativePath, wslHosts) =>
          ask({ kind: 'open-file', worktreeId, relativePath, wslHosts }),
        runAction: (action) => ask({ kind: 'run-action', action }),
        openFolderWorkspace: (folderWorkspaceId, wslHosts) =>
          ask({ kind: 'open-folder-workspace', folderWorkspaceId, wslHosts }),
        waitForWslHostWorkspace: (workspaceId, wslHosts, timeoutMs) =>
          ask(
            { kind: 'wait-for-wsl-host-workspace', workspaceId, wslHosts, timeoutMs },
            timeoutMs + RENDERER_REPLY_GRACE_MS
          ),
        openWslHostWorkspace: (workspaceId, wslHosts) =>
          ask({ kind: 'open-wsl-host-workspace', workspaceId, wslHosts })
      }
    : null
}

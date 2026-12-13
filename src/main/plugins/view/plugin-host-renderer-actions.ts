import {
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
  /** A workspace on a connected server, by the id `workspace.list` gives and its host. */
  openWorkspace(workspaceId: string, hostId: string): Promise<void>
  /** A bot's Home/chat; `hostId` picks the host when two have the bot's id. */
  openBot(botId: string, hostId?: string): Promise<void>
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
    // An unknown or unreachable host is a service that is not running; a missing workspace or bot is
    // a failed action. The message keeps the two apart for the plugin.
    const unavailable =
      reply.code === PLUGIN_VIEW_NO_WORKSPACE_CODE ||
      reply.code === 'action_unavailable' ||
      reply.code === 'host_not_found'
    throw new PluginHostCallError(unavailable ? 'unavailable' : 'action_failed', reply.message)
  }
}

export function getPluginHostRendererActions(): PluginHostRendererActions | null {
  return request
    ? {
        openFile: (worktreeId, relativePath) =>
          ask({ kind: 'open-file', worktreeId, relativePath }),
        runAction: (action) => ask({ kind: 'run-action', action }),
        openFolderWorkspace: (folderWorkspaceId) =>
          ask({ kind: 'open-folder-workspace', folderWorkspaceId }),
        openWorkspace: (workspaceId, hostId) =>
          ask({ kind: 'open-workspace', workspaceId, hostId }),
        openBot: (botId, hostId) =>
          ask({ kind: 'open-bot', botId, ...(hostId === undefined ? {} : { hostId }) })
      }
    : null
}

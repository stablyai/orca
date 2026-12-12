import {
  PLUGIN_VIEW_NO_WORKSPACE_CODE,
  type PluginViewReply,
  type PluginViewRequestBody
} from '../../../shared/plugins/view/plugin-view-protocol'
import type { PluginCommandAliasActionId } from '../../../shared/plugins/contributions/plugin-command-actions'
import type { PluginChatOpenResult } from '../../../shared/plugins/workers/plugin-host-api-chat-navigation'
import type { PluginHostCallScope } from '../workers/host-api/plugin-host-call-scope'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'

/** What a worker's `editor.open` and `commands.run` ask of Orca's window. */
export type PluginHostRendererActions = {
  openFile(worktreeId: string, relativePath: string): Promise<void>
  runAction(action: PluginCommandAliasActionId): Promise<void>
  openFolderWorkspace(folderWorkspaceId: string): Promise<void>
  openChatSession(
    body: Extract<PluginViewRequestBody, { kind: 'open-chat-session' }>,
    scope: PluginHostCallScope
  ): Promise<PluginChatOpenResult>
}

/** Sends one request to the main window's renderer; null when there is no window to ask. */
export type PluginHostRendererRequest = (
  body: PluginViewRequestBody,
  scope?: PluginHostCallScope
) => Promise<PluginViewReply> | null

// Set by the desktop app's view binding (Electron stays out of this module); null in headless serve.
let request: PluginHostRendererRequest | null = null

export function setPluginHostRendererRequest(next: PluginHostRendererRequest | null): void {
  request = next
}

async function ask(body: PluginViewRequestBody, scope?: PluginHostCallScope) {
  scope?.assertActive()
  if (scope?.signal?.aborted) {
    throw new PluginHostCallError('cancelled', 'Chat open was cancelled')
  }
  const pending = request?.(body, scope) ?? null
  if (!pending) {
    throw new PluginHostCallError('unavailable', 'Orca has no window open to do this in')
  }
  const reply = await pending.catch((error: unknown) => {
    scope?.assertActive()
    if (scope?.signal?.aborted) {
      throw new PluginHostCallError('cancelled', 'Chat open was cancelled')
    }
    throw new PluginHostCallError(
      'unavailable',
      error instanceof Error ? error.message : String(error)
    )
  })
  scope?.assertActive()
  if (!reply.ok) {
    if (scope?.signal?.aborted) {
      throw new PluginHostCallError('cancelled', 'Chat open was cancelled')
    }
    if (reply.code === 'ambiguous_workspace') {
      throw new PluginHostCallError('conflict', reply.message)
    }
    if (reply.code === 'chat_open_unauthorized') {
      throw new PluginHostCallError('unavailable', reply.message)
    }
    const unavailable =
      reply.code === PLUGIN_VIEW_NO_WORKSPACE_CODE || reply.code === 'action_unavailable'
    throw new PluginHostCallError(unavailable ? 'unavailable' : 'action_failed', reply.message)
  }
  return reply
}

export function getPluginHostRendererActions(): PluginHostRendererActions | null {
  return request
    ? {
        openFile: async (worktreeId, relativePath) => {
          await ask({ kind: 'open-file', worktreeId, relativePath })
        },
        runAction: async (action) => {
          await ask({ kind: 'run-action', action })
        },
        openFolderWorkspace: async (folderWorkspaceId) => {
          await ask({ kind: 'open-folder-workspace', folderWorkspaceId })
        },
        openChatSession: async (body, scope) => {
          const { chatOpen } = await ask(body, scope)
          if (!chatOpen) {
            throw new PluginHostCallError('unavailable', 'Orca did not confirm the chat navigation')
          }
          return chatOpen
        }
      }
    : null
}

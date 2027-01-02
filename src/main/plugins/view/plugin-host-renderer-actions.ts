import { ZodError } from 'zod'
import {
  PLUGIN_CHAT_REFUSED_CODE,
  PLUGIN_CHAT_RETRY_CODE,
  PLUGIN_VIEW_NO_WORKSPACE_CODE,
  type PluginChatMessageOutcome,
  type PluginViewReply,
  type PluginViewWslHost,
  type PluginViewRequestBody
} from '../../../shared/plugins/view/plugin-view-protocol'
import type { PluginCommandAliasActionId } from '../../../shared/plugins/contributions/plugin-command-actions'
import type { PluginErrorCode } from '#shared/plugins/frames/plugin-protocol'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  PluginHostCallError,
  type PluginHostCallScope
} from '../workers/host-api/plugin-host-call-scope'

type WslHosts = readonly PluginViewWslHost[] | null

const FAILURE_CODES: ReadonlyMap<string, PluginErrorCode> = new Map([
  [PLUGIN_VIEW_NO_WORKSPACE_CODE, 'unavailable'],
  ['action_unavailable', 'unavailable'],
  [PLUGIN_CHAT_RETRY_CODE, 'unavailable'],
  [PLUGIN_CHAT_REFUSED_CODE, 'not_permitted']
])

/** What a worker's `editor.open` and `commands.run` ask of Orca's window. */
export type PluginHostRendererActions = {
  openFile(worktreeId: string, relativePath: string, wslHosts: WslHosts): Promise<void>
  runAction(action: PluginCommandAliasActionId): Promise<void>
  openFolderWorkspace(folderWorkspaceId: string, wslHosts: WslHosts): Promise<void>
  openWslHostWorkspace(workspaceId: string, wslHosts: WslHosts): Promise<void>
  /** What became of `messageId`; undefined without one. */
  openChat(
    chat: { workspaceId: string; sessionId: string; messageId?: string },
    wslHosts: WslHosts
  ): Promise<PluginChatMessageOutcome | undefined>
}

/** Sends one request to the main window's renderer; null when there is no window to ask. */
export type PluginHostRendererRequest = (
  body: PluginViewRequestBody,
  pluginKey: string,
  scope: PluginHostCallScope
) => Promise<PluginViewReply> | null

// Set by the desktop app's view binding (Electron stays out of this module); null in headless serve.
let request: PluginHostRendererRequest | null = null

export function setPluginHostRendererRequest(next: PluginHostRendererRequest | null): void {
  request = next
}

export function getPluginHostRendererActions(
  pluginKey: string,
  scope: PluginHostCallScope
): PluginHostRendererActions | null {
  async function askForReply(body: PluginViewRequestBody): Promise<PluginViewReply & { ok: true }> {
    const pending = request?.(body, pluginKey, scope) ?? null
    if (!pending) {
      throw new PluginHostCallError('unavailable', 'Orca has no window open to do this in')
    }
    const reply = await pending.catch((error: unknown) => {
      if (error instanceof PluginHostCallError || error instanceof ZodError) {
        throw error
      }
      throw new PluginHostCallError('unavailable', errorMessage(error))
    })
    if (!reply.ok) {
      throw new PluginHostCallError(FAILURE_CODES.get(reply.code) ?? 'action_failed', reply.message)
    }
    return reply
  }
  async function ask(body: PluginViewRequestBody): Promise<void> {
    await askForReply(body)
  }
  return request
    ? {
        openFile: (worktreeId, relativePath, wslHosts) =>
          ask({ kind: 'open-file', worktreeId, relativePath, wslHosts }),
        runAction: (action) => ask({ kind: 'run-action', action }),
        openFolderWorkspace: (folderWorkspaceId, wslHosts) =>
          ask({ kind: 'open-folder-workspace', folderWorkspaceId, wslHosts }),
        openWslHostWorkspace: (workspaceId, wslHosts) =>
          ask({ kind: 'open-wsl-host-workspace', workspaceId, wslHosts }),
        openChat: async (chat, wslHosts) =>
          (await askForReply({ kind: 'open-chat', ...chat, wslHosts })).message
      }
    : null
}

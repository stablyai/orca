import {
  PLUGIN_VIEW_NO_WORKSPACE_CODE,
  type PluginViewReply,
  type PluginViewRequestBody
} from '../../../shared/plugins/view/plugin-view-protocol'
import type { PluginCommandAliasActionId } from '../../../shared/plugins/contributions/plugin-command-actions'
import { PluginHostCallError } from '../workers/host-api/plugin-host-call-scope'

export type PluginOpenBotItemInput = {
  workspaceId?: string
  botId?: string
  hostId?: string
  itemNumber?: number
  itemUid?: string
  revealInSidebar?: boolean
}

/** What a worker's desktop-window actions (`editor.open`, `commands.run`, `workspace.open`, `botItem.open`) ask of Orca's window. */
export type PluginHostRendererActions = {
  openFile(worktreeId: string, relativePath: string): Promise<void>
  runAction(action: PluginCommandAliasActionId): Promise<void>
  openFolderWorkspace(
    folderWorkspaceId: string,
    options?: { revealInSidebar?: boolean }
  ): Promise<void>
  revealInSidebar(workspaceId?: string): Promise<void>
  openBotItem(params: PluginOpenBotItemInput): Promise<void>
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

export function getPluginHostRendererActions(): PluginHostRendererActions | null {
  return request
    ? {
        openFile: (worktreeId, relativePath) =>
          ask({ kind: 'open-file', worktreeId, relativePath }),
        runAction: (action) => ask({ kind: 'run-action', action }),
        openFolderWorkspace: (folderWorkspaceId, options) =>
          ask({
            kind: 'open-folder-workspace',
            folderWorkspaceId,
            ...(options?.revealInSidebar === undefined
              ? {}
              : { revealInSidebar: options.revealInSidebar })
          }),
        revealInSidebar: (workspaceId) =>
          ask({
            kind: 'reveal-sidebar',
            ...(workspaceId === undefined ? {} : { workspaceId })
          }),
        openBotItem: (params) => ask({ kind: 'open-bot-item', ...params })
      }
    : null
}

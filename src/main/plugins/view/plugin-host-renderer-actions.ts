import {
  PLUGIN_VIEW_NO_WORKSPACE_CODE,
  type PluginViewReply,
  type PluginViewRequestBody
} from '../../../shared/plugins/view/plugin-view-protocol'
import type { PluginCommandAliasActionId } from '../../../shared/plugins/contributions/plugin-command-actions'
import {
  PluginHostCallError,
  type PluginHostCallScope
} from '../workers/host-api/plugin-host-call-scope'
import type { TerminalJumpList } from '../../../shared/plugins/workers/plugin-host-api-terminal-methods'

export type PluginHostRendererActions = {
  listTerminalJumpTargets(): Promise<TerminalJumpList>
  jumpToTerminal(targetId: string, scope: PluginHostCallScope): Promise<boolean>
  openFile(worktreeId: string, relativePath: string): Promise<void>
  runAction(action: PluginCommandAliasActionId): Promise<void>
  openFolderWorkspace(folderWorkspaceId: string): Promise<void>
}

/** Sends one request to the owning renderer; null when there is no window to ask. */
export type PluginHostRendererRequest = (
  body: PluginViewRequestBody,
  scope?: PluginHostCallScope
) => Promise<PluginViewReply> | null

// Set by the desktop app's view binding (Electron stays out of this module); null in headless serve.
let request: PluginHostRendererRequest | null = null

export function setPluginHostRendererRequest(next: PluginHostRendererRequest | null): void {
  request = next
}

async function ask(
  body: PluginViewRequestBody,
  scope?: PluginHostCallScope
): Promise<Extract<PluginViewReply, { ok: true }>> {
  const pending = request?.(body, scope) ?? null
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
  return reply
}

async function perform(body: PluginViewRequestBody): Promise<void> {
  await ask(body)
}

export function getPluginHostRendererActions(): PluginHostRendererActions | null {
  return request
    ? {
        listTerminalJumpTargets: async () => {
          const { terminalJumpList } = await ask({ kind: 'list-terminal-jump-targets' })
          if (!terminalJumpList) {
            throw new PluginHostCallError('unavailable', 'No terminal list from the desktop')
          }
          return terminalJumpList
        },
        jumpToTerminal: async (targetId, scope) =>
          (await ask({ kind: 'jump-to-terminal', targetId }, scope)).accepted === true,
        openFile: (worktreeId, relativePath) =>
          perform({ kind: 'open-file', worktreeId, relativePath }),
        runAction: (action) => perform({ kind: 'run-action', action }),
        openFolderWorkspace: (folderWorkspaceId) =>
          perform({ kind: 'open-folder-workspace', folderWorkspaceId })
      }
    : null
}

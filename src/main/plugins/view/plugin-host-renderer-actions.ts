import { ZodError } from 'zod'
import {
  PLUGIN_VIEW_NO_WORKSPACE_CODE,
  type PluginViewReply,
  type PluginViewWslHost,
  type PluginViewRequestBody
} from '../../../shared/plugins/view/plugin-view-protocol'
import type { PluginCommandAliasActionId } from '../../../shared/plugins/contributions/plugin-command-actions'
import { errorMessage } from '../../../shared/errors/error-message'
import {
  PluginHostCallError,
  type PluginHostCallScope
} from '../workers/host-api/plugin-host-call-scope'

type WslHosts = readonly PluginViewWslHost[] | null
const RENDERER_REPLY_GRACE_MS = 500

/** What a worker's `editor.open` and `commands.run` ask of Orca's window. */
export type PluginHostRendererActions = {
  openFile(worktreeId: string, relativePath: string, wslHosts: WslHosts): Promise<void>
  runAction(action: PluginCommandAliasActionId): Promise<void>
  openFolderWorkspace(folderWorkspaceId: string, wslHosts: WslHosts): Promise<void>
  waitForWslHostWorkspace(
    workspaceId: string,
    wslHosts: WslHosts,
    timeoutMs: number,
    signal?: AbortSignal
  ): Promise<void>
  openWslHostWorkspace(workspaceId: string, wslHosts: WslHosts, signal?: AbortSignal): Promise<void>
}

/** Sends one request to the main window's renderer; null when there is no window to ask. */
export type PluginHostRendererRequest = (
  body: PluginViewRequestBody,
  pluginKey: string,
  scope: PluginHostCallScope,
  timeoutMs?: number,
  signal?: AbortSignal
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
  async function ask(
    body: PluginViewRequestBody,
    timeoutMs?: number,
    signal?: AbortSignal
  ): Promise<void> {
    scope.assertActive()
    const activeSignal = signal ?? scope.signal
    activeSignal?.throwIfAborted()
    const pending = request?.(body, pluginKey, scope, timeoutMs, activeSignal) ?? null
    if (!pending) {
      throw new PluginHostCallError('unavailable', 'Orca has no window open to do this in')
    }
    const reply = await pending.catch((error: unknown) => {
      if (error instanceof PluginHostCallError || error instanceof ZodError) {
        throw error
      }
      throw new PluginHostCallError('unavailable', errorMessage(error))
    })
    scope.assertActive()
    activeSignal?.throwIfAborted()
    if (!reply.ok) {
      const unavailable =
        reply.code === PLUGIN_VIEW_NO_WORKSPACE_CODE ||
        reply.code === 'workspace_not_found' ||
        reply.code === 'action_unavailable'
      throw new PluginHostCallError(unavailable ? 'unavailable' : 'action_failed', reply.message)
    }
  }
  return request
    ? {
        openFile: (worktreeId, relativePath, wslHosts) =>
          ask({ kind: 'open-file', worktreeId, relativePath, wslHosts }),
        runAction: (action) => ask({ kind: 'run-action', action }),
        openFolderWorkspace: (folderWorkspaceId, wslHosts) =>
          ask({ kind: 'open-folder-workspace', folderWorkspaceId, wslHosts }),
        waitForWslHostWorkspace: (workspaceId, wslHosts, timeoutMs, signal) =>
          ask(
            { kind: 'wait-for-wsl-host-workspace', workspaceId, wslHosts, timeoutMs },
            timeoutMs + RENDERER_REPLY_GRACE_MS,
            signal
          ),
        openWslHostWorkspace: (workspaceId, wslHosts, signal) =>
          ask({ kind: 'open-wsl-host-workspace', workspaceId, wslHosts }, undefined, signal)
      }
    : null
}

import {
  PLUGIN_VIEW_NO_WORKSPACE_CODE,
  type PluginViewReply,
  type PluginViewRequestBody
} from '../../../shared/plugins/view/plugin-view-protocol'
import type { PluginCommandAliasActionId } from '../../../shared/plugins/contributions/plugin-command-actions'
import {
  PluginHostCallError,
  pluginHostCallRevoked,
  type PluginHostCallScope
} from '../workers/host-api/plugin-host-call-scope'

/** What a worker's `editor.open` and `commands.run` ask of Orca's window. */
export type PluginHostRendererActions = {
  openFile(worktreeId: string, relativePath: string): Promise<void>
  runAction(action: PluginCommandAliasActionId): Promise<void>
  openFolderWorkspace(folderWorkspaceId: string): Promise<void>
  /** A workspace on a connected server, by the id `workspace.list` gives and its host. */
  openWorkspace(workspaceId: string, hostId: string, scope?: PluginHostRendererScope): Promise<void>
  /** A bot's Home/chat; `hostId` picks the host when two have the bot's id. */
  openBot(botId: string, hostId?: string, scope?: PluginHostRendererScope): Promise<void>
}

/** The approval and cancellation a view request keeps for as long as it waits in the renderer. */
export type PluginHostRendererScope = Pick<PluginHostCallScope, 'assertActive' | 'signal'>

/** Rechecked while the request is out: main stops it once the plugin loses approval or its caller. */
export type PluginHostRendererRequestOptions = {
  assertActive?: () => void
  signal?: AbortSignal
}

/** Sends one request to the main window's renderer; null when there is no window to ask. */
export type PluginHostRendererRequest = (
  body: PluginViewRequestBody,
  options?: PluginHostRendererRequestOptions
) => Promise<PluginViewReply> | null

// Set by the desktop app's view binding (Electron stays out of this module); null in headless serve.
let request: PluginHostRendererRequest | null = null

export function setPluginHostRendererRequest(next: PluginHostRendererRequest | null): void {
  request = next
}

/** A revocation the request saw, or one still visible in the scope, becomes `consent_required`. */
function relayFailure(
  error: unknown,
  options: PluginHostRendererRequestOptions | undefined
): PluginHostCallError | Error {
  if (error instanceof PluginHostCallError) {
    return error
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return error
  }
  try {
    options?.assertActive?.()
  } catch {
    return pluginHostCallRevoked()
  }
  return new PluginHostCallError(
    'unavailable',
    error instanceof Error ? error.message : String(error)
  )
}

async function ask(
  body: PluginViewRequestBody,
  options?: PluginHostRendererRequestOptions
): Promise<void> {
  const pending = request?.(body, options) ?? null
  if (!pending) {
    throw new PluginHostCallError('unavailable', 'Orca has no window open to do this in')
  }
  let reply: PluginViewReply
  try {
    reply = await pending
  } catch (error) {
    throw relayFailure(error, options)
  }
  // Why again: the window may have finished after the plugin was disabled, and success would lie.
  try {
    options?.assertActive?.()
  } catch {
    throw pluginHostCallRevoked()
  }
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

function scopeOptions(
  scope?: PluginHostRendererScope
): PluginHostRendererRequestOptions | undefined {
  return scope
    ? {
        assertActive: () => scope.assertActive(),
        ...(scope.signal === undefined ? {} : { signal: scope.signal })
      }
    : undefined
}

export function getPluginHostRendererActions(): PluginHostRendererActions | null {
  return request
    ? {
        openFile: (worktreeId, relativePath) =>
          ask({ kind: 'open-file', worktreeId, relativePath }),
        runAction: (action) => ask({ kind: 'run-action', action }),
        openFolderWorkspace: (folderWorkspaceId) =>
          ask({ kind: 'open-folder-workspace', folderWorkspaceId }),
        openWorkspace: (workspaceId, hostId, scope) =>
          ask({ kind: 'open-workspace', workspaceId, hostId }, scopeOptions(scope)),
        openBot: (botId, hostId, scope) =>
          ask(
            { kind: 'open-bot', botId, ...(hostId === undefined ? {} : { hostId }) },
            scopeOptions(scope)
          )
      }
    : null
}

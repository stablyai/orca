import {
  parseExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { PluginHostCallError } from './plugin-host-call-scope'

/** A paired Orca server's workspace, as `workspace.list` names it. */
export type PluginRuntimeWorkspace = { hostId: `runtime:${string}`; worktreeId: string }

/** `runtime:<encoded environment>|<the server's own worktree id or folder key>`. */
export function pluginRuntimeWorkspaceId(environmentId: string, worktreeId: string): string {
  return composeWorktreeHostIdentity(toRuntimeExecutionHostId(environmentId), worktreeId)
}

function runtimeHostPrefix(workspaceId: string) {
  const separator = workspaceId.indexOf('|')
  const prefix = separator > 0 ? workspaceId.slice(0, separator) : ''
  const host = parseExecutionHostId(prefix)
  return host?.kind === 'runtime' ? { host, prefix, rest: workspaceId.slice(separator + 1) } : null
}

/** The server workspace an id names, or null for any id not spelled exactly as listed. */
export function parsePluginRuntimeWorkspaceId(workspaceId: string): PluginRuntimeWorkspace | null {
  const parsed = runtimeHostPrefix(workspaceId)
  // Only the canonical spelling, so one workspace never has two ids.
  if (
    !parsed ||
    !parsed.rest ||
    toRuntimeExecutionHostId(parsed.host.environmentId) !== parsed.prefix
  ) {
    return null
  }
  return { hostId: parsed.host.id, worktreeId: parsed.rest }
}

/** Refuses a paired server's workspace id where only this Orca's own workspaces are reachable;
 *  passed on as `id:<it>`, it could match a local row recorded with that host. */
export function assertNotPluginRuntimeWorkspaceId(workspaceId: string): void {
  if (runtimeHostPrefix(workspaceId)) {
    throw new PluginHostCallError(
      'invalid_params',
      'this workspace is on a paired Orca server; only workspace.open takes its id'
    )
  }
}

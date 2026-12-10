import type { PluginHostCallScope } from '../workers/host-api/plugin-host-call-scope'
import type { AgentSessionExecutionLocation } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { composeWorktreeHostIdentity } from '../../../shared/worktree/host-qualified-identity'
import { parseWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { worktreeIdsEqual } from '../../../shared/worktree/id'
import type { RuntimeWorkspaceFileTargets } from '../../runtime/workspaces/workspace-file-session-targets'

const pending = new Map<
  string,
  { scope: PluginHostCallScope; workspaceId: string; sessionId: string; restore: boolean }
>()

export function registerPluginChatOpen(
  requestId: string,
  target: { workspaceId: string; orcaSessionId: string; restore: boolean },
  scope: PluginHostCallScope
): void {
  pending.set(requestId, {
    scope,
    workspaceId: target.workspaceId,
    sessionId: target.orcaSessionId,
    restore: target.restore
  })
}

export function unregisterPluginChatOpen(requestId: string): void {
  pending.delete(requestId)
}

export function pluginChatOpenIsAuthorized(requestId: string, sessionId?: string): boolean {
  const call = pending.get(requestId)
  if (!call || call.scope.signal?.aborted || (sessionId && sessionId !== call.sessionId)) {
    return false
  }
  try {
    call.scope.assertActive()
    return true
  } catch {
    return false
  }
}

export function pluginChatRecoverySelector(requestId: string, sessionId: string): string | null {
  const call = pending.get(requestId)
  return call?.restore && pluginChatOpenIsAuthorized(requestId, sessionId) ? call.workspaceId : null
}

export async function matchesPluginChatRecoverySelector(
  selector: string,
  location: AgentSessionExecutionLocation,
  runtime: Pick<RuntimeWorkspaceFileTargets, 'resolveRuntimeFileTarget'>
): Promise<boolean> {
  if (location.executionHostId !== LOCAL_EXECUTION_HOST_ID) {
    return false
  }
  if (
    parseWorkspaceKey(location.workspaceId)?.type === 'folder' &&
    selector === composeWorktreeHostIdentity(location.executionHostId, location.workspaceId)
  ) {
    return true
  }
  if (!selector.startsWith('identity:')) {
    return worktreeIdsEqual(selector, location.workspaceId)
  }
  const target = await runtime.resolveRuntimeFileTarget(selector)
  return (
    target.executionHostId === location.executionHostId &&
    worktreeIdsEqual(target.worktree.id, location.workspaceId)
  )
}

import {
  agentSessionExecutionLocationsEqual,
  type AgentSessionExecutionLocation
} from '../../../../shared/agent-session/lifecycle/agent-session-record'

/** A fork may open in another worktree, but its agent's saved chat must stay on the same machine. */
export function staysOnSourceHost(
  source: AgentSessionExecutionLocation,
  fork: AgentSessionExecutionLocation
): boolean {
  return source.executionHostId === fork.executionHostId && source.wslDistro === fork.wslDistro
}

/** The folder a fork into another worktree launches in; undefined when it stays in the source's. */
export async function cwd(
  deps: { resolveWorkspacePath?: (workspaceId: string) => Promise<string> },
  source: AgentSessionExecutionLocation,
  fork: { location: AgentSessionExecutionLocation },
  name: string,
  fail: (message: string, reason: 'launchFolderMissing') => never
): Promise<string | undefined> {
  if (agentSessionExecutionLocationsEqual(source, fork.location)) {
    return undefined
  }
  return (
    (await deps.resolveWorkspacePath?.(fork.location.workspaceId).catch(() => undefined)) ??
    fail(
      `${name} could not open the new worktree. Open it again and try again.`,
      'launchFolderMissing'
    )
  )
}

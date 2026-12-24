import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import { projectPreferredAgent } from '../../../../shared/agent-launch/choices/project-preferred-agent'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import type { ProspectiveWorkspace } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'

export function workspaceProjectAgent(
  repos: readonly Repo[],
  workspace: ProspectiveWorkspace,
  hostId: ExecutionHostId | undefined
): TuiAgent | undefined {
  const repoId = workspace.worktreeId
    ? getRepoIdFromWorktreeId(workspace.worktreeId)
    : workspace.repoId
  return repoId && hostId
    ? projectPreferredAgent(findIndexedRepoOwnerForHost(repos, repoId, hostId))
    : undefined
}

// Only the derived default changes. Never write the project's choice back to the host's settings.
export function withProjectAgent<T extends { disabledTuiAgents?: readonly TuiAgent[] } | null>(
  settings: T,
  agent: TuiAgent | undefined
): T {
  return settings && agent && !settings.disabledTuiAgents?.includes(agent)
    ? { ...settings, defaultTuiAgent: agent }
    : settings
}

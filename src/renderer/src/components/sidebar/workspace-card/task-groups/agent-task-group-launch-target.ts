import type { AppState } from '@/store/types'
import {
  findFirstIndexedWorktree,
  findIndexedWorktreeOwner,
  findIndexedWorktreeOwnerForHost
} from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import { getResourceExecutionHostIdForWorktree } from '@/lib/workspace/ownership/worktree-runtime-owner'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectActiveTabForWorktree } from '@/store/slices/tabs/active-tab-selection'
import {
  agentTaskGroupsOfHostRow,
  selectWorkspaceAgentTaskGroups
} from '@/store/slices/ui/agent-task-group-source'
import { structuredAgentSessionTabId } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
import type { AgentTaskGroup } from '../../../../../../shared/agent-task-groups/agent-task-groups'
import {
  UNRESOLVED_OWNER_HOST_ID,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { agentTaskGroupWorkspaceKey } from './agent-task-group-workspace-key'
import { taskGroupWorkspaceRoot } from './agent-task-group-chat-filing'

const NO_GROUPS: readonly AgentTaskGroup[] = []

export type TaskGroupLaunchTarget = {
  workspaceKey: string
  executionHostId: ExecutionHostId | undefined
  /** The host the launch must run on, so the session starts on the copy whose groups it joins. */
  launchExecutionHostId: ExecutionHostId
  /** The root of that copy, which a group folder must sit inside; null when there is none. */
  workspaceRoot: string | null
  activeTabId: string | null
  groups: readonly AgentTaskGroup[]
  /** Null: the session goes under the branch, outside every group. */
  group: AgentTaskGroup | null
}

/**
 * Where a new session from the tab bar's + belongs: the group picked in that menu while the same
 * tab is in front, otherwise the group of the conversation in front, otherwise the branch.
 */
export function resolveTaskGroupLaunchTarget(
  state: AppState,
  worktreeId: string
): TaskGroupLaunchTarget {
  // The owner lookup a launch uses when no host is named: the copy in front, else the id's owner.
  const launchExecutionHostId = getResourceExecutionHostIdForWorktree(state, worktreeId)
  const activeHostId =
    state.activeWorktreeId === worktreeId ? state.activeWorkspaceExecutionHostId : null
  const isFolder = parseWorkspaceKey(worktreeId)?.type === 'folder'
  // Conflicting owners leave the launch without a host, so no copy's groups are offered.
  const launchHostResolved = launchExecutionHostId !== UNRESOLVED_OWNER_HOST_ID
  // Another host can list the same id, so the groups come from the launch's copy, keyed by that
  // row's own host as its sidebar card keys them; a row naming no host counts only when it is the
  // id's only owner.
  const worktreesByRepo = selectWorktreesByRepo(state) ?? {}
  const launchRow =
    activeHostId || isFolder || !launchHostResolved
      ? null
      : (findIndexedWorktreeOwnerForHost(worktreesByRepo, worktreeId, launchExecutionHostId) ??
        (findIndexedWorktreeOwner(worktreesByRepo, worktreeId)
          ? (findFirstIndexedWorktree(worktreesByRepo, worktreeId) ?? null)
          : null))
  const executionHostId = activeHostId ?? launchRow?.hostId
  const workspaceKey = agentTaskGroupWorkspaceKey(worktreeId, executionHostId)
  // Read from that row itself: looking it up again by a row's missing host would take the id's
  // first row. With no copy to name, the session goes under the branch, not another copy's group.
  const namesCopy = Boolean(activeHostId || isFolder)
  const record = launchRow
    ? agentTaskGroupsOfHostRow(state, launchRow, worktreeId, executionHostId)
    : namesCopy
      ? selectWorkspaceAgentTaskGroups(state, worktreeId, executionHostId)
      : undefined
  const workspaceRoot = launchRow
    ? launchRow.path
    : namesCopy
      ? taskGroupWorkspaceRoot(state, worktreeId, executionHostId)
      : null
  const active = selectActiveTabForWorktree(state, worktreeId)
  const activeTabId = active?.id ?? null
  const groups = record?.groups ?? NO_GROUPS
  const choice = state.agentTaskGroupLaunchChoiceByWorkspace[workspaceKey]
  // A conversation row is filed by its terminal id or by its chat's tab or session id.
  const groupId =
    choice && choice.activeTabId === activeTabId
      ? choice.groupId
      : active && record
        ? (record.groupIdByTabId[active.entityId] ??
          record.groupIdByTabId[active.id] ??
          record.groupIdByTabId[structuredAgentSessionTabId(active.entityId)] ??
          null)
        : null
  return {
    workspaceKey,
    executionHostId,
    launchExecutionHostId,
    workspaceRoot,
    activeTabId,
    groups,
    group: groups.find((candidate) => candidate.id === groupId) ?? null
  }
}

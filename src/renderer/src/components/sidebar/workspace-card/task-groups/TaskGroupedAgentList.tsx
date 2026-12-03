import React, { useCallback, useEffect, useMemo } from 'react'
import { useAppStore } from '@/store/index'
import { selectWorkspaceAgentTaskGroups } from '@/store/slices/ui/agent-task-group-source'
import { moveDeviceAgentTaskGroupsToHosts } from '@/store/slices/ui/agent-task-group-host-move'
import { useAgentPresentation } from '../activity/useWorktreeAgentRows'
import { useIsWorktreePickingSendTarget } from '../activity/use-worktree-agent-send-targets'
import type { WorkspaceAgentTaskGroups } from '../../../../../../shared/agent-task-groups/agent-task-groups'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { agentTaskGroupWorkspaceKey } from './agent-task-group-workspace-key'

export { AGENT_ROW_TAB_ID_ATTR } from './agent-task-group-workspace-key'
import { AgentTaskGroupSection } from './AgentTaskGroupSection'

type GroupedRoots = { ungrouped: string[]; byGroup: Map<string, string[]> }
type BranchesComponent<Context> = React.ComponentType<{
  keysToRender: readonly string[]
  context: Context
  timerActive: boolean
  root?: boolean
}>

const EMPTY_KEYS: readonly string[] = []

/** `folded` hides the card's whole conversation list behind its title chevron. */
export function useAgentTaskGroupsList(
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined
): 'none' | 'open' | 'folded' {
  // Cards mount once workspaces are listed: the first moment this device's older groups can move.
  useEffect(() => moveDeviceAgentTaskGroupsToHosts(useAppStore), [])
  return useAppStore((s) => {
    const record = selectWorkspaceAgentTaskGroups(s, worktreeId, executionHostId)
    if (!record || record.groups.length === 0) {
      return 'none'
    }
    return record.listCollapsed ? 'folded' : 'open'
  })
}

/**
 * Whether the compact mark stack must leave the card's list in view: while a prompt picks its target
 * agent, or while the task group list is shown, since its title chevron is what folds it then.
 */
export function useListHeldOpen(
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined,
  markStack: boolean
): boolean {
  const pickingSendTarget = useIsWorktreePickingSendTarget(worktreeId, markStack)
  const groupsShown = useAppStore((s) => {
    const record = selectWorkspaceAgentTaskGroups(s, worktreeId, executionHostId)
    return Boolean(record && record.groups.length > 0 && !record.listCollapsed)
  })
  return pickingSendTarget || groupsShown
}

/** While a prompt picks its target agent in this workspace, folded cards and groups show their agents. */
function useChoosingSendTarget(worktreeId: string): boolean {
  return useAppStore((s) => s.agentSendPopoverTargetMode?.worktreeId === worktreeId)
}

/**
 * A folded card hides its conversations; one with task groups shows them even before any agent runs.
 * Picking a send target unfolds it for the moment without changing the saved fold.
 */
export function useShowsAgentList(
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined,
  hasRoots: boolean
): boolean {
  const list = useAgentTaskGroupsList(worktreeId, executionHostId)
  const choosingTarget = useChoosingSendTarget(worktreeId)
  return list === 'open' || (hasRoots && (list === 'none' || choosingTarget))
}

/** Root rows split by their conversation's task group; null keeps the ungrouped card layout. */
export function useTaskGroupedRoots(
  worktreeId: string,
  executionHostId: ExecutionHostId | undefined,
  roots: readonly string[]
): { groups: WorkspaceAgentTaskGroups; grouped: GroupedRoots } | null {
  const taskGroups = useAppStore((s) =>
    selectWorkspaceAgentTaskGroups(s, worktreeId, executionHostId)
  )
  // A pane's tab never changes, so the roots channel covers it; the joined string keeps snapshots stable.
  const rootTabIds = useAgentPresentation(
    `roots\0${worktreeId}`,
    useCallback((p) => roots.map((key) => p.row(key)?.tab.id ?? '').join('\n'), [roots])
  )
  return useMemo(() => {
    if (!taskGroups) {
      return null
    }
    const tabIds = rootTabIds.split('\n')
    const byGroup = new Map<string, string[]>(taskGroups.groups.map((group) => [group.id, []]))
    const ungrouped: string[] = []
    roots.forEach((key, index) => {
      const groupId = taskGroups.groupIdByTabId[tabIds[index] ?? '']
      ;((groupId ? byGroup.get(groupId) : undefined) ?? ungrouped).push(key)
    })
    return { groups: taskGroups, grouped: { ungrouped, byGroup } }
  }, [rootTabIds, roots, taskGroups])
}

/** Ungrouped conversations keep their usual place; each task group follows as a foldable section. */
export function TaskGroupedAgentList<Context>({
  worktreeId,
  executionHostId,
  taskGroups,
  context,
  Branches
}: {
  worktreeId: string
  executionHostId: ExecutionHostId | undefined
  taskGroups: NonNullable<ReturnType<typeof useTaskGroupedRoots>>
  context: Context
  Branches: BranchesComponent<Context>
}): React.JSX.Element {
  const { groups, grouped } = taskGroups
  const renderBranches = (keys: readonly string[], timerActive: boolean) => (
    <Branches keysToRender={keys} context={context} timerActive={timerActive} root />
  )
  const workspaceKey = agentTaskGroupWorkspaceKey(worktreeId, executionHostId)
  const choosingTarget = useChoosingSendTarget(worktreeId)
  return (
    <>
      {/* Task groups lead; standalone conversations follow them. */}
      {groups.groups.map((group, index) => {
        const keys = grouped.byGroup.get(group.id) ?? EMPTY_KEYS
        return (
          <AgentTaskGroupSection
            key={group.id}
            group={group}
            index={index}
            groupCount={groups.groups.length}
            workspaceKey={workspaceKey}
            worktreeId={worktreeId}
            executionHostId={executionHostId}
            conversationCount={keys.length}
            revealFolded={choosingTarget}
          >
            {renderBranches(keys, !group.collapsed || choosingTarget)}
          </AgentTaskGroupSection>
        )
      })}
      {grouped.ungrouped.length > 0 ? renderBranches(grouped.ungrouped, true) : null}
    </>
  )
}

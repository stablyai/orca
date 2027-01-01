import { useMemo } from 'react'
import { readAgentSendTargetWorktreeId } from './use-agent-send-target'
import { agentRowDisplayDotState } from '#shared/agent-row-dot-state'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { getFolderWorkspaceWorktree } from '#shared/folder-workspaces/folder-workspace-worktree'
import { getWorktreeHostIdentity } from '#shared/worktree/host-qualified-identity'
import type { Worktree } from '#shared/worktree/types'
import { useAppStoreFieldsWhen } from '@/store/use-app-store-keys'
import { useShallow } from '@/store/shallow'
import type { DashboardAgentRow } from '@/lib/agent-status/presentation/dashboard-agent-row'
import { getSharedWorktreeAgentRowsSelector } from '../../workspace-card/activity/worktree-agent-rows-projection'
import { selectAgentRowsUnread } from '../../workspace-card/activity/worktree-card-agent-ack-inputs'
import {
  agentRowFields,
  type AgentRowState
} from '../../workspace-card/activity/worktree-agent-host-ownership'
import type { AgentRowUnreadState } from '@/store/slices/agent-status/projection/dashboard-row-bucket'
import type { AppState } from '@/store/types'
import { currentWindowProjectScope } from '@/lib/workspace/ownership/window-ownership-client'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  setAgentActivityFilter,
  useAgentActivityFilter,
  type ActivityChoice
} from '../controls/agent-activity-filter'

function matches(
  state: AgentRowUnreadState,
  row: DashboardAgentRow,
  choices: readonly ActivityChoice[]
): boolean {
  switch (agentRowDisplayDotState(row)) {
    case 'working':
    case 'monitoring':
      return choices.includes('working')
    case 'permission':
    case 'blocked':
    case 'waiting':
      return choices.includes('needsInput')
    case 'done':
      return choices.includes('unread') && selectAgentRowsUnread(state, [row])[0]
    case 'failed':
    case 'interrupted':
      return choices.includes('failed')
    case 'idle':
      return choices.includes('idle')
    // Only a confirmed status can match a filter.
    case 'unconfirmed':
    case 'unverifiable':
      return false
  }
}

type ChildrenByParent = ReadonlyMap<string, readonly Worktree[]>

// Keep the path to a match. A hidden project's workspaces can only appear below their
// folder parent, including when no cards are mounted to publish shortcut targets.
function createActivityMatcher(
  choices: readonly ActivityChoice[],
  worktrees: readonly Worktree[],
  folders: readonly FolderWorkspace[],
  children: ChildrenByParent,
  sendTarget?: string | null
) {
  const parents = new Map<string, string>()
  const candidates = [...worktrees, ...folders.map((folder) => getFolderWorkspaceWorktree(folder))]
  for (const [parent, rows] of children) {
    for (const row of rows) {
      parents.set(getWorktreeHostIdentity(row), parent)
    }
  }
  return (state: AgentRowState & AgentRowUnreadState) => {
    const matching = new Set<string>()
    for (const worktree of candidates) {
      if (worktree.id !== sendTarget) {
        if (!state.agentStatusByPaneKey.projection.keys(worktree.id).length) {
          continue
        }
        const rows = getSharedWorktreeAgentRowsSelector(worktree.id, worktree.hostId)(state)
        if (!rows.some((row) => matches(state, row, choices))) {
          continue
        }
      }
      let identity: string | undefined = getWorktreeHostIdentity(worktree)
      while (identity && !matching.has(identity)) {
        matching.add(identity)
        identity = parents.get(identity)
      }
    }
    return matching
  }
}

/** Activation and keyboard navigation can run with no mounted workspace list. */
export function readAgentActivityMatches(state: AppState): ReadonlySet<string> | undefined {
  const choices = useAgentActivityFilter.getState()
  if (!choices.length || currentWindowProjectScope()?.kind === 'tab') {
    return undefined
  }
  const statuses = readRuntimeStatuses()
  return createActivityMatcher(
    choices,
    getIndexedAllWorktrees(selectWorktreesByRepo(state)),
    selectFolderWorkspaces(state),
    selectSidebarChildrenByParentIdentity(state, statuses),
    readAgentSendTargetWorktreeId(state, statuses)
  )(state)
}

export function revealActivityFilteredWorktree(
  state: AppState,
  worktree: Pick<Worktree, 'id' | 'hostId'>
): void {
  const matches = readAgentActivityMatches(state)
  if (matches && !matches.has(getWorktreeHostIdentity(worktree))) {
    setAgentActivityFilter([])
  }
}

export function useAgentActivityMatches(
  choices: readonly ActivityChoice[],
  worktrees: readonly Worktree[],
  folders: readonly FolderWorkspace[],
  sendTarget: string | null,
  children: ChildrenByParent
) {
  const select = useMemo(
    () =>
      choices.length
        ? createActivityMatcher(choices, worktrees, folders, children, sendTarget)
        : () => undefined,
    [choices, worktrees, folders, children, sendTarget]
  )
  return useAppStoreFieldsWhen(
    choices.length > 0,
    [...agentRowFields, 'agentStatusEpoch', 'acknowledgedAgentsByPaneKey'],
    useShallow(select),
    undefined
  )
}

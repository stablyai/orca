import { useMemo } from 'react'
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
import { agentRowFields } from '../../workspace-card/activity/worktree-agent-host-ownership'
import type { AgentRowUnreadState } from '@/store/slices/agent-status/projection/dashboard-row-bucket'
import type { ActivityChoice } from '../controls/agent-activity-filter'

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

// Read the card projection before grouping. A collapsed project has no mounted cards.
export function useAgentActivityMatches(
  choices: readonly ActivityChoice[],
  worktrees: readonly Worktree[],
  folders: readonly FolderWorkspace[],
  sendTarget: string | null
) {
  const enabled = choices.length > 0
  const candidates = useMemo(
    () =>
      enabled ? [...worktrees, ...folders.map((folder) => getFolderWorkspaceWorktree(folder))] : [],
    [enabled, worktrees, folders]
  )
  return useAppStoreFieldsWhen(
    enabled,
    [...agentRowFields, 'agentStatusEpoch', 'acknowledgedAgentsByPaneKey'],
    useShallow((state) => {
      const matching = new Set<string>()
      for (const worktree of candidates) {
        if (
          worktree.id === sendTarget ||
          (state.agentStatusByPaneKey.projection.keys(worktree.id).length > 0 &&
            getSharedWorktreeAgentRowsSelector(
              worktree.id,
              worktree.hostId
            )(state).some((row) => matches(state, row, choices)))
        ) {
          matching.add(getWorktreeHostIdentity(worktree))
        }
      }
      return matching
    }),
    undefined
  )
}

import type { AppState } from '../../../store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

type AgentStatusPendingRetryState = Pick<
  AppState,
  | 'folderWorkspaces'
  | 'projectGroups'
  | 'workspaceSessionReady'
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
  | 'terminalLayoutsByTabId'
  | 'worktreesByRepo'
  | 'repos'
  | 'recentlyClosedAgentStatusTabIds'
  | 'recentlyRetiredAgentStatusPaneKeys'
>

export function shouldRetryPendingAgentStatusesAfterStoreUpdate(
  current: AgentStatusPendingRetryState,
  previous: AgentStatusPendingRetryState
): boolean {
  return (
    current.workspaceSessionReady !== previous.workspaceSessionReady ||
    selectFolderWorkspaces(current) !== selectFolderWorkspaces(previous) ||
    current.projectGroups !== previous.projectGroups ||
    current.tabsByWorktree !== previous.tabsByWorktree ||
    current.unifiedTabsByWorktree !== previous.unifiedTabsByWorktree ||
    current.terminalLayoutsByTabId !== previous.terminalLayoutsByTabId ||
    selectWorktreesByRepo(current) !== selectWorktreesByRepo(previous) ||
    current.repos !== previous.repos ||
    current.recentlyClosedAgentStatusTabIds !== previous.recentlyClosedAgentStatusTabIds ||
    current.recentlyRetiredAgentStatusPaneKeys !== previous.recentlyRetiredAgentStatusPaneKeys
  )
}

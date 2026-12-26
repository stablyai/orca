import type { AppState } from '@/store/types'
import { getActiveSidebarWorkspaceId } from '../../../../shared/workspace/identity/workspace-scope'

export type HighlightedSidebarWorkspaceState = Pick<
  AppState,
  'activeView' | 'agentDashboardDrawerOpen' | 'activeWorkspaceKey' | 'activeWorktreeId'
>

/** The workspace the sidebar presents as current: none while a full-page view or the dashboard drawer is showing. */
export function selectHighlightedSidebarWorkspaceId(
  s: HighlightedSidebarWorkspaceState
): string | null {
  return s.activeView === 'tasks' || s.activeView === 'activity' || s.agentDashboardDrawerOpen
    ? null
    : getActiveSidebarWorkspaceId(s.activeWorkspaceKey, s.activeWorktreeId)
}

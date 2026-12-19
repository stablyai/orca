import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { isWorkspaceNotificationMutedBySidebarFilters } from './hidden-workspace-notification-mute'
import { isWorkspaceUnreadMuted } from './worktree-notification-mute'

/** A workspace whose attention is silenced entirely: no unread, banner, sound or push. */
export function isWorkspaceAttentionMuted(
  state: AppState,
  statuses: RuntimeStatuses,
  workspaceId: string
): boolean {
  return (
    isWorkspaceUnreadMuted(state, workspaceId) ||
    isWorkspaceNotificationMutedBySidebarFilters(state, statuses, workspaceId)
  )
}

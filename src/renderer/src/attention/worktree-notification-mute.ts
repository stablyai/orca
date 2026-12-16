import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { isWorkspaceNotificationMutedBySidebarFilters } from './hidden-workspace-notification-mute'

/** The user's per-worktree "Mute Notifications" choice. Unlike sidebar-filter muting, this
 *  silences only interruptions (banner, sound, push, tray dot); unread state still updates unless
 *  the Notifications setting "Muted workspaces still show unread" is off. */
export function isWorktreeNotificationDeliveryMuted(
  state: Pick<AppState, 'notificationsMutedByWorktree'>,
  workspaceId: string
): boolean {
  return state.notificationsMutedByWorktree?.[workspaceId] === true
}

/** A workspace whose attention is silenced entirely: no unread, banner, sound or push. */
export function isWorkspaceAttentionMuted(
  state: AppState,
  statuses: RuntimeStatuses,
  workspaceId: string
): boolean {
  return (
    (state.settings?.notifications?.mutedWorkspacesShowUnread === false &&
      isWorktreeNotificationDeliveryMuted(state, workspaceId)) ||
    isWorkspaceNotificationMutedBySidebarFilters(state, statuses, workspaceId)
  )
}

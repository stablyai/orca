import type { AppState } from '@/store/types'

/** The user's per-worktree "Mute Notifications" choice. Unlike sidebar-filter muting, this
 *  silences only interruptions (banner, sound, push, tray dot); unread state still updates unless
 *  the Notifications setting "Muted workspaces still show unread" is off. */
export function isWorktreeNotificationDeliveryMuted(
  state: Pick<AppState, 'notificationsMutedByWorktree'>,
  workspaceId: string
): boolean {
  return state.notificationsMutedByWorktree?.[workspaceId] === true
}

/** A muted workspace that also must not turn unread ("Muted workspaces still show unread" is off). */
export function isWorkspaceUnreadMuted(
  state: Pick<AppState, 'notificationsMutedByWorktree' | 'settings'>,
  workspaceId: string
): boolean {
  return (
    state.settings?.notifications?.mutedWorkspacesShowUnread === false &&
    isWorktreeNotificationDeliveryMuted(state, workspaceId)
  )
}

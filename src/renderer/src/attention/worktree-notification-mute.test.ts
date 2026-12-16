import { describe, expect, it } from 'vitest'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { isWorkspaceAttentionMuted } from './worktree-notification-mute'

function state(mutedWorkspacesShowUnread: boolean | undefined): AppState {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these members.
  return {
    notificationsMutedByWorktree: { 'muted-child': true },
    settings: {
      notifications: mutedWorkspacesShowUnread === undefined ? {} : { mutedWorkspacesShowUnread }
    }
  } as unknown as AppState
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused while the sidebar-filter mute is off.
const statuses = {} as RuntimeStatuses

describe('isWorkspaceAttentionMuted', () => {
  it('keeps a muted workspace from turning unread only once "Muted workspaces still show unread" is off', () => {
    expect(isWorkspaceAttentionMuted(state(undefined), statuses, 'muted-child')).toBe(false)
    expect(isWorkspaceAttentionMuted(state(true), statuses, 'muted-child')).toBe(false)
    expect(isWorkspaceAttentionMuted(state(false), statuses, 'muted-child')).toBe(true)
    expect(isWorkspaceAttentionMuted(state(false), statuses, 'unmuted-sibling')).toBe(false)
  })
})

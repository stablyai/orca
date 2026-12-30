import type { WorktreeUnreadChange } from '../../../../../shared/worktree/metadata/worktree-unread-change'
import type { AppState } from '../../types'
import { createSavedWorkspaceFieldSync } from '../worktrees/metadata/saved-workspace-field-sync'

const unreadSync = createSavedWorkspaceFieldSync()

export const trackWorkspaceUnreadWrite = unreadSync.trackWrite

export function adoptSavedWorkspaceUnread(
  setState: (update: (state: AppState) => AppState | Partial<AppState>) => void,
  { worktreeId, hostId, isUnread }: WorktreeUnreadChange
): void {
  unreadSync.adopt(setState, worktreeId, hostId, { isUnread })
}

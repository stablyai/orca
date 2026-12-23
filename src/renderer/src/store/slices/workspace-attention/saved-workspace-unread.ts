import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { WorktreeUnreadChange } from '../../../../../shared/worktree/metadata/worktree-unread-change'
import type { AppState } from '../../types'
import { applyDetectedWorktreeUpdates } from '../worktrees/listing/detected-worktree-meta'
import { applyWorktreeUpdates } from '../worktrees/metadata/worktree-meta-update-application'

/** This window's own unread writes under way, with what main last announced per host meanwhile. */
const writes = new Map<string, { count: number; held: Map<ExecutionHostId, () => void> }>()

export function trackWorkspaceUnreadWrite(worktreeId: string, operation: Promise<unknown>): void {
  const write = writes.get(worktreeId) ?? { count: 0, held: new Map<ExecutionHostId, () => void>() }
  writes.set(worktreeId, write)
  write.count += 1
  const settle = (): void => {
    write.count -= 1
    if (write.count === 0) {
      writes.delete(worktreeId)
      write.held.forEach((adopt) => adopt())
    }
  }
  void operation.then(settle, settle)
}

/**
 * Shows the flag main saved, for any window. During this window's own write the row already shows a
 * newer value; main announces a write before answering it, so its last word applies after that.
 */
export function adoptSavedWorkspaceUnread(
  setState: (update: (state: AppState) => AppState | Partial<AppState>) => void,
  { worktreeId, hostId, isUnread }: WorktreeUnreadChange
): void {
  const adopt = (): void =>
    setState((s) => {
      const updates = { isUnread }
      const worktreesByRepo = applyWorktreeUpdates(s.worktreesByRepo, worktreeId, updates, hostId)
      const detected = s.detectedWorktreesByRepo
      const nextDetected = applyDetectedWorktreeUpdates(detected, worktreeId, updates, hostId)
      return worktreesByRepo === s.worktreesByRepo && nextDetected === detected
        ? s
        : { worktreesByRepo, detectedWorktreesByRepo: nextDetected }
    })
  const write = writes.get(worktreeId)
  if (write) {
    write.held.set(hostId, adopt)
  } else {
    adopt()
  }
}

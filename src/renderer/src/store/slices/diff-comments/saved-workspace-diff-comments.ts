import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorktreeDiffCommentsChange } from '#shared/worktree/metadata/worktree-diff-comments-change'
import type { AppState } from '../../types'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../workspaces/catalog/workspace-record-fields'
import { applyDetectedWorktreeUpdates } from '../worktrees/listing/detected-worktree-meta'
import { applyWorktreeUpdates } from '../worktrees/metadata/worktree-meta-update-application'

/** This window's own diff-comment writes under way, with what main last announced per host meanwhile. */
const writes = new Map<string, { count: number; held: Map<ExecutionHostId, () => void> }>()

export function trackWorkspaceDiffCommentsWrite(
  worktreeId: string,
  operation: Promise<unknown>
): void {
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
 * Applies the saved review notes main announced, for any window. During this window's own write
 * the store already holds a newer optimistic list; main announces a write before answering it,
 * so its last word applies once the local write settles (#88854).
 */
export function adoptSavedWorkspaceDiffComments(
  setState: (update: (state: AppState) => AppState | Partial<AppState>) => void,
  { worktreeId, hostId, diffComments }: WorktreeDiffCommentsChange
): void {
  const adopt = (): void =>
    setState((s) => {
      const updates = { diffComments }
      const listed = selectWorktreesByRepo(s)
      const worktreesByRepo = applyWorktreeUpdates(listed, worktreeId, updates, hostId)
      const detected = selectDetectedWorktreesByRepo(s)
      const nextDetected = applyDetectedWorktreeUpdates(detected, worktreeId, updates, hostId)
      return worktreesByRepo === listed && nextDetected === detected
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

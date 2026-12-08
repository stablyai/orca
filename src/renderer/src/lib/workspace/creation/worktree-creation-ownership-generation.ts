import type { WorktreeCreationSurfaceState } from './worktree-creation-surface-state'
import { selectWorktreeCreationSurfaceShown } from './worktree-creation-surface-state'

let generation = 0

export function worktreeCreationOwnershipGeneration(): number {
  return generation
}

/** A newly visible owner invalidates older actions even if it leaves before they finish. */
export function recordWorktreeCreationOwnership(
  previous: WorktreeCreationSurfaceState,
  next: WorktreeCreationSurfaceState
): void {
  if (
    next.activeView !== 'terminal' ||
    next.activePendingCreationId == null ||
    (next.activeView === previous.activeView &&
      next.activePendingCreationId === previous.activePendingCreationId &&
      next.pendingWorktreeCreations === previous.pendingWorktreeCreations)
  ) {
    return
  }
  if (
    selectWorktreeCreationSurfaceShown(next) &&
    (next.activePendingCreationId !== previous.activePendingCreationId ||
      !selectWorktreeCreationSurfaceShown(previous))
  ) {
    generation++
  }
}

// Pure creation-surface reads, light enough for store slices to import.
import type { UISlice } from '@/store/slices/ui/ui-slice-contract'
import type { AppState } from '@/store/types'
import type { PendingWorktreeCreation } from './pending-worktree-creation'

/** A creation shows its panel while loading, and keeps it to report an error. */
export function pendingWorktreeCreationIsVisible(
  entry: PendingWorktreeCreation | undefined
): boolean {
  return entry !== undefined && (entry.loaderVisible || entry.status === 'error')
}

export type WorktreeCreationSurfaceInput = {
  activeView: UISlice['activeView']
  activePendingCreationId: string | null
  hasActivePendingCreation: boolean
}

export function shouldShowWorktreeCreationSurface({
  activeView,
  activePendingCreationId,
  hasActivePendingCreation
}: WorktreeCreationSurfaceInput): boolean {
  return activeView === 'terminal' && activePendingCreationId !== null && hasActivePendingCreation
}

/** Partial: store slices and observers also read narrowed states that may omit creation fields. */
export type WorktreeCreationSurfaceState = Partial<
  Pick<AppState, 'activeView' | 'activePendingCreationId' | 'pendingWorktreeCreations'>
>

export function selectWorktreeCreationSurfaceShown(state: WorktreeCreationSurfaceState): boolean {
  const { activeView, activePendingCreationId } = state
  if (activeView !== 'terminal' || activePendingCreationId == null) {
    return false
  }
  return shouldShowWorktreeCreationSurface({
    activeView,
    activePendingCreationId,
    hasActivePendingCreation: pendingWorktreeCreationIsVisible(
      state.pendingWorktreeCreations?.[activePendingCreationId]
    )
  })
}

/**
 * The workspace the right sidebar speaks for. Creation keeps the prior workspace active until handoff,
 * but the sidebar shows the pending workspace, which has none yet: no Bot, folder or remote panels,
 * and nothing remembered for or written to the prior workspace.
 */
export function selectRightSidebarOwnerId(
  state: WorktreeCreationSurfaceState & Pick<AppState, 'activeWorktreeId'>
): string | null {
  return selectWorktreeCreationSurfaceShown(state) ? null : state.activeWorktreeId
}

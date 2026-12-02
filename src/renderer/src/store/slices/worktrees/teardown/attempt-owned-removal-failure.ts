import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeSliceSet } from '../listing/worktree-slice-types'
import type { WorktreeRemovalFailure } from './worktree-delete-state-types'

/** Writes a failed attempt's row only while that attempt still owns it; returns whether it did. */
export function writeAttemptRemovalFailure(
  set: WorktreeSliceSet,
  args: {
    deleteStateKey: string
    attemptId: number
    executionHostId: ExecutionHostId | null | undefined
    error: string
    failure: WorktreeRemovalFailure
  }
): boolean {
  const { deleteStateKey, attemptId, executionHostId, error, failure } = args
  let current = false
  set((s) => {
    // A newer attempt, writer or rename replaced this row: never overwrite it.
    if (s.deleteStateByWorktreeId[deleteStateKey]?.attemptId !== attemptId) {
      return s
    }
    current = true
    return {
      deleteStateByWorktreeId: {
        ...s.deleteStateByWorktreeId,
        [deleteStateKey]: {
          isDeleting: false,
          ...(executionHostId ? { executionHostId } : {}),
          error,
          attemptId,
          canForceDelete: failure.canForceDelete,
          forceDeleteReason: failure.forceDeleteReason,
          ...(failure.sessionRefusal ? { sessionRefusal: true } : {}),
          ...(failure.sessionObservation ? { sessionObservation: failure.sessionObservation } : {}),
          // Only archive-hook refusal can be retried via waiver rather than state repair (#19334).
          ...(failure.canWaiveArchiveHook ? { canWaiveArchiveHook: true } : {}),
          ...(failure.lockReason ? { lockReason: failure.lockReason } : {})
        }
      }
    }
  })
  return current
}

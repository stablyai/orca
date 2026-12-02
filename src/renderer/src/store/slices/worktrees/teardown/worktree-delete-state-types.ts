import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { WorktreeForceDeleteReason } from '../../../../../../shared/worktree/removal/removal'
import type { Worktree } from '../../../../../../shared/worktree/types'

export type WorktreeDeleteState = {
  isDeleting: boolean
  phase?: 'deleting' | 'queued'
  executionHostId?: ExecutionHostId | null
  error: string | null
  canForceDelete: boolean
  forceDeleteReason: WorktreeForceDeleteReason | null
  lockReason?: string | null
  /** The removal was refused by a failed archive hook, so "Delete anyway" is offered (#19334). */
  canWaiveArchiveHook?: boolean
  /** True only for a validated typed session refusal of this row's target, never from text. */
  sessionRefusal?: boolean
  sessionObservation?: 'live' | 'unconfirmed'
  /** The removeWorktree attempt that owns this row; other attempts' writes and delayed clears skip it. */
  attemptId?: number
}

/** One attempt's failure verdict; only removeWorktree builds it, from typed provenance first. */
export type WorktreeRemovalFailure = {
  canForceDelete: boolean
  forceDeleteReason: WorktreeForceDeleteReason | null
  sessionRefusal: boolean
  sessionObservation?: 'live' | 'unconfirmed'
  canWaiveArchiveHook: boolean
  lockReason: string | null
}

export const NO_REMOVAL_FAILURE_AFFORDANCES: WorktreeRemovalFailure = {
  canForceDelete: false,
  forceDeleteReason: null,
  sessionRefusal: false,
  canWaiveArchiveHook: false,
  lockReason: null
}

/** Which delete-state rows a clear may remove. */
export type WorktreeDeleteStateClearOptions = {
  /** Delayed overlay clears: never remove a row any removeWorktree attempt owns. */
  unlessOwned?: boolean
  /** Deliberate user open or close: keep only a row whose owning attempt is still deleting. */
  unlessOwnedByLiveAttempt?: boolean
}

export function isWorktreeDeleteStateClearBlocked(
  state: WorktreeDeleteState | undefined,
  options: WorktreeDeleteStateClearOptions | undefined
): boolean {
  if (state?.attemptId === undefined) {
    return false
  }
  return (
    options?.unlessOwned === true ||
    (options?.unlessOwnedByLiveAttempt === true && state.isDeleting)
  )
}

export type WorktreeDeleteStateTarget = Pick<Worktree, 'id' | 'hostId'>

/** True once the row's own removal has started; a queued row still owns its terminals and may stay. */
export function hasWorktreeTeardownStarted(state: WorktreeDeleteState | undefined): boolean {
  return state?.isDeleting === true && state.phase !== 'queued'
}

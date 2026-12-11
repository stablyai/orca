import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  hasWorktreeTeardownStarted,
  type WorktreeDeleteState
} from '../../../../store/slices/worktrees/teardown/worktree-delete-state-types'
import {
  composeWorktreeHostIdentity,
  getWorktreeHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'

export function getDeleteStateForWorktreeHost(
  worktree: Pick<Worktree, 'id' | 'hostId'>,
  states: Readonly<Record<string, WorktreeDeleteState | undefined>>
): WorktreeDeleteState | undefined {
  const qualifiedState = worktree.hostId ? states[getWorktreeHostIdentity(worktree)] : undefined
  if (qualifiedState) {
    return qualifiedState
  }
  const legacyState = states[worktree.id]
  return legacyState?.executionHostId &&
    worktree.hostId &&
    legacyState.executionHostId !== worktree.hostId
    ? undefined
    : legacyState
}

export type WorktreeRemovalCheckState = {
  deleteStateByWorktreeId?: Readonly<Record<string, WorktreeDeleteState | undefined>>
  getKnownWorktreeById?: (
    worktreeId: string,
    executionHostId?: ExecutionHostId
  ) => Pick<Worktree, 'id' | 'hostId' | 'removing' | 'removalError'> | undefined
}

/** True when a worktree's deletion has started, is marked removing on its host, or failed removal and awaits retry/cleanup. */
export function isWorktreeRemovalPendingOrFailed(
  state: WorktreeRemovalCheckState,
  worktreeId: string,
  executionHostId?: ExecutionHostId
): boolean {
  const worktree = state.getKnownWorktreeById?.(worktreeId, executionHostId)
  if (worktree?.removing === true || Boolean(worktree?.removalError)) {
    return true
  }
  const states = state.deleteStateByWorktreeId
  if (!states) {
    return false
  }
  const fallbackState =
    (executionHostId
      ? states[composeWorktreeHostIdentity(executionHostId, worktreeId)]
      : undefined) ?? states[worktreeId]
  const deleteState = worktree
    ? getDeleteStateForWorktreeHost(worktree, states)
    : fallbackState?.executionHostId &&
        executionHostId &&
        fallbackState.executionHostId !== executionHostId
      ? undefined
      : fallbackState
  const hasNonRefusalDeleteError =
    Boolean(deleteState?.error) && !deleteState?.canForceDelete && !deleteState?.canWaiveArchiveHook
  return hasWorktreeTeardownStarted(deleteState) || hasNonRefusalDeleteError
}

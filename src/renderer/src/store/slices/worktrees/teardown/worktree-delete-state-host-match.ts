import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeDeleteState } from './worktree-delete-state-types'
import type { WorktreeRemovalOutcome } from './renderer-remove-worktree-result'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'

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

export function isSupersededRemovalSuppressed(
  result: WorktreeRemovalOutcome,
  worktree: Pick<Worktree, 'id' | 'hostId'>,
  states: Readonly<Record<string, WorktreeDeleteState | undefined>>
): boolean {
  return (
    !result.ok &&
    result.superseded === true &&
    getDeleteStateForWorktreeHost(worktree, states) !== undefined
  )
}

import type { GitConflictOperation } from '../../../../../../shared/git/status/git-status-types'

export function shouldRenderCommitArea(
  unresolvedConflictCount: number,
  conflictOperation: GitConflictOperation,
  sequencerRecoverySupported = true
): boolean {
  return (
    unresolvedConflictCount === 0 &&
    (conflictOperation === 'unknown' ||
      (conflictOperation === 'revert' && !sequencerRecoverySupported))
  )
}

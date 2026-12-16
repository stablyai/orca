import {
  isWorkspaceCleanupHeadLanded,
  type WorkspaceCleanupCandidate
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'

export type WorkspaceCleanupGitState = 'clean' | 'dirty' | 'unpushed' | 'unknown'

/** Unpushed outranks unknown: a lost commit is worse than an unreadable status. */
export function getWorkspaceCleanupGitState(
  candidate: WorkspaceCleanupCandidate
): WorkspaceCleanupGitState {
  // Commits ahead of an upstream can already be in the base after a squash.
  if (
    !isWorkspaceCleanupHeadLanded(candidate.git.merge) &&
    ((candidate.git.upstreamAhead ?? 0) > 0 || candidate.blockers.includes('unpushed-commits'))
  ) {
    return 'unpushed'
  }
  if (
    candidate.git.clean === null ||
    candidate.blockers.includes('git-status-error') ||
    candidate.blockers.includes('unknown-base')
  ) {
    return 'unknown'
  }
  return candidate.git.clean ? 'clean' : 'dirty'
}

import {
  shouldHideWorkspaceCleanupCandidate,
  type WorkspaceCleanupCandidate,
  type WorkspaceCleanupDismissal
} from '../../../../../shared/workspace-cleanup/workspace-cleanup'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'

/** Adds or drops the `dismissed` blocker so it matches `dismissals`. */
export function applyWorkspaceCleanupDismissal(
  candidate: WorkspaceCleanupCandidate,
  dismissals: Record<string, WorkspaceCleanupDismissal>
): WorkspaceCleanupCandidate {
  const dismissed = shouldHideWorkspaceCleanupCandidate(
    candidate,
    getWorkspaceCleanupDismissal(candidate, dismissals)
  )
  if (dismissed === candidate.blockers.includes('dismissed')) {
    return candidate
  }
  return {
    ...candidate,
    blockers: dismissed
      ? [...candidate.blockers, 'dismissed']
      : candidate.blockers.filter((blocker) => blocker !== 'dismissed')
  }
}

export function getWorkspaceCleanupDismissal(
  candidate: WorkspaceCleanupCandidate,
  dismissals: Record<string, WorkspaceCleanupDismissal>
): WorkspaceCleanupDismissal | undefined {
  return (
    dismissals[getWorkspaceCleanupCandidateIdentity(candidate)] ?? dismissals[candidate.worktreeId]
  )
}

import type { WorkspaceCleanupCandidate } from '../../../../../../shared/workspace-cleanup/workspace-cleanup'
import type { WorkspaceCleanupRemoveResult } from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { getWorkspaceCleanupCandidateIdentity } from '../../../../../../shared/workspace-cleanup/workspace-cleanup-host-identity'

/** An empty failure list is not removal: a superseded row reports neither, so only the host-qualified identity proves it. */
export function reportsWorkspaceCleanupRemoval(
  result: Pick<WorkspaceCleanupRemoveResult, 'failures' | 'removedIdentities'>,
  candidate: WorkspaceCleanupCandidate
): boolean {
  return (
    result.failures.length === 0 &&
    (result.removedIdentities ?? []).includes(getWorkspaceCleanupCandidateIdentity(candidate))
  )
}

import { CheckoutIdentityRefusal } from '../../../shared/worktree/removal/removal'
import type { WorktreeRemovalRecord } from './worktree-removal-records'

export function assertCleanupDiscardResumeAllowed(
  record: WorktreeRemovalRecord,
  explicitForceRetry = false
): void {
  if (record.cleanupDiscard && !record.trashPath && !explicitForceRetry) {
    throw new CheckoutIdentityRefusal(
      'Automatic cleanup was interrupted before deletion. Run cleanup again to recheck the workspace, or explicitly retry its removal.'
    )
  }
}

import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { WorkerTerminalResourceRow } from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import { readWorkerTerminalReleaseAttempt } from '../../../../../orchestration/db/worker-terminal/worker-terminal-release-attempt'
import type { WorkerReleaseReceipt } from './worker-release-completion'
import {
  archiveSummary,
  pendingReleaseRecovery,
  receiptForUnchangedRelease,
  supersededReleaseRecovery
} from './worker-terminal-resource-presentation'

export type WorkerReleaseAdmission =
  | { kind: 'current'; row: WorkerTerminalResourceRow }
  | { kind: 'answered'; receipt: WorkerReleaseReceipt }

/**
 * Whether the release admitted at `admittedAttempt` (the keep-open revision) may still act, decided from
 * the row as it is now. Evidence gathered before a keep-open never decides, or writes onto, a newer request.
 * Callers act on `current` with no await in between. `requireReleasing`: only a committed close is current.
 */
export function classifyReleaseRow(
  db: OrchestrationDb,
  dispatchId: string,
  resourceId: string,
  admittedAttempt: number,
  options: {
    requireReleasing?: boolean
    processAction?: WorkerReleaseReceipt['processAction']
  } = {}
): WorkerReleaseAdmission {
  const { requireReleasing = false, processAction = 'none' } = options
  const row = db.getWorkerTerminalResource(resourceId)
  if (!row || !holdsReleaseIntent(row, dispatchId)) {
    // Settled, unknown, kept, withdrawn, or another custody (redacted): the row as it is answers.
    return { kind: 'answered', receipt: receiptForUnchangedRelease(dispatchId, row, processAction) }
  }
  const pending = (recovery: string): WorkerReleaseAdmission => ({
    kind: 'answered',
    receipt: {
      dispatchId,
      state: 'release_pending',
      processAction,
      archive: archiveSummary(row),
      recovery
    }
  })
  if (readWorkerTerminalReleaseAttempt(db, row.id) !== admittedAttempt) {
    return pending(supersededReleaseRecovery(dispatchId))
  }
  if (requireReleasing && row.release_state !== 'releasing') {
    // This release's own request, not yet committed: pending, with no claim that anything replaced it.
    return pending(pendingReleaseRecovery(dispatchId))
  }
  return { kind: 'current', row }
}

/** A release that stops without acting answers from the row as it is now. */
export function receiptForReleaseRow(
  db: OrchestrationDb,
  dispatchId: string,
  resourceId: string,
  admittedAttempt: number
): WorkerReleaseReceipt {
  const admission = classifyReleaseRow(db, dispatchId, resourceId, admittedAttempt)
  return admission.kind === 'answered'
    ? admission.receipt
    : receiptForUnchangedRelease(dispatchId, admission.row)
}

/** Identity or lease is unproven: retain the release it admitted, and only that one. */
export function retainUnproven(
  db: OrchestrationDb,
  dispatchId: string,
  resourceId: string,
  admittedAttempt: number
): WorkerReleaseReceipt {
  const admission = classifyReleaseRow(db, dispatchId, resourceId, admittedAttempt)
  if (admission.kind === 'answered') {
    return admission.receipt
  }
  return receiptForUnchangedRelease(
    dispatchId,
    db.revertWorkerTerminalReleaseToRetained(resourceId, 'identity_unproven', dispatchId)
  )
}

/** This dispatch still owns the row and a release of it is under way: requested or closing. */
export function holdsReleaseIntent(
  resource: WorkerTerminalResourceRow,
  dispatchId: string
): boolean {
  return (
    resource.owner_dispatch_id === dispatchId &&
    resource.ownership_state === 'owned' &&
    (resource.release_state === 'requested' || resource.release_state === 'releasing')
  )
}

/** This dispatch still owns the row and its close is committed. */
export function isStillReleasing(resource: WorkerTerminalResourceRow, dispatchId: string): boolean {
  return (
    resource.owner_dispatch_id === dispatchId &&
    resource.ownership_state === 'owned' &&
    resource.release_state === 'releasing'
  )
}

import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import type { WorkerReleaseReceipt } from './worker-release-completion'
import {
  archiveSummary,
  receiptForUnchangedRelease,
  unknownWriteApplied
} from './worker-terminal-resource-presentation'

export function releaseUnknownRecovery(dispatchId: string): string {
  return `Inspect with: orca orchestration worker-show --dispatch ${dispatchId} --json — then retry worker-release with a fresh request ID (omit --retry-request to let the CLI generate one). Reusing the prior request ID only replays this release_unknown receipt. Never substitute a broad terminal close.`
}

/** Leaves this release as unknown with its reason, unless the row was settled or handed on meanwhile. */
export function leaveReleaseUnknown(
  db: OrchestrationDb,
  dispatchId: string,
  resourceId: string,
  reason: string,
  processAction: WorkerReleaseReceipt['processAction'] = 'none'
): WorkerReleaseReceipt {
  const unknown = db.terminalArchives.markWorkerTerminalReleaseUnknown(
    resourceId,
    reason,
    dispatchId
  )
  if (!unknownWriteApplied(unknown, dispatchId)) {
    return receiptForUnchangedRelease(dispatchId, unknown, processAction)
  }
  return {
    dispatchId,
    state: 'release_unknown',
    processAction,
    // The row as it is now: a Keep open since the capture may have dropped that output record.
    archive: archiveSummary(unknown),
    lastError: unknown.release_error ?? reason,
    recovery: releaseUnknownRecovery(dispatchId)
  }
}

import type { OrchestrationDb } from '../../../../../orchestration/db/orchestration-db'
import {
  liveWorkerTerminalAutoReleaseAt,
  type WorkerTerminalResourceRow,
  type WorkerTerminalRetainedReason
} from '../../../../../orchestration/terminal-authority/release/worker-terminal-ownership'
import type { WorkerReleaseReceipt } from './worker-release-completion'
import { releaseUnknownRecovery } from './worker-release-unknown-recovery'
import { parseWorkerTerminalPriorOwnerIds } from '../../../../../orchestration/db/pane-key-match'

export function exposeWorkerTerminalResource(resource: WorkerTerminalResourceRow): {
  id: string
  ownershipState: string
  releaseState: string
  retainedReason: string | null
  terminalHandle: string
  worktreeId: string | null
  endpointId: string | null
  endpointIncarnation: string | null
  originDispatchId: string
  ownerDispatchId: string
  /** Earlier owners, oldest first; each settled before the next took the terminal. */
  priorOwnerDispatchIds: string[]
  releaseRequestedAt: string | null
  releaseCompletedAt: string | null
  releaseError: string | null
  recoveryAttemptCount: number
  lastRecoveryAt: string | null
  autoReleaseAt: string | null
  archive: { source: string | null; status: string | null }
} {
  return {
    id: resource.id,
    ownershipState: resource.ownership_state,
    releaseState: resource.release_state,
    retainedReason: resource.retained_reason,
    terminalHandle: resource.terminal_handle,
    worktreeId: resource.worktree_id,
    endpointId: resource.endpoint_id,
    endpointIncarnation: resource.endpoint_incarnation,
    originDispatchId: resource.origin_dispatch_id,
    ownerDispatchId: resource.owner_dispatch_id,
    priorOwnerDispatchIds:
      parseWorkerTerminalPriorOwnerIds(resource.prior_owner_dispatch_ids) ?? [],
    releaseRequestedAt: resource.release_requested_at,
    releaseCompletedAt: resource.release_completed_at,
    releaseError: resource.release_error,
    recoveryAttemptCount: resource.recovery_attempt_count,
    lastRecoveryAt: resource.last_recovery_at,
    autoReleaseAt: liveWorkerTerminalAutoReleaseAt(resource),
    archive: { source: resource.archive_source, status: resource.archive_status }
  }
}

export function archiveSummary(
  resource: WorkerTerminalResourceRow | null
): { source: string | null; status: string | null } | null {
  if (!resource) {
    return null
  }
  if (!resource.archive_source && !resource.archive_status) {
    return null
  }
  return { source: resource.archive_source, status: resource.archive_status }
}

export function exposeWorkerRetainReceipt(
  dispatchId: string,
  retained: ReturnType<OrchestrationDb['retainWorkerTerminalResource']>
): WorkerReleaseReceipt {
  if (retained.disposition === 'already_released') {
    return {
      dispatchId,
      state: 'already_released',
      processAction: 'none',
      archive: archiveSummary(retained.resource)
    }
  }
  if (retained.disposition === 'no_owned_resource') {
    return {
      dispatchId,
      state: 'retained',
      reason: 'no_owned_resource',
      processAction: 'none',
      archive: null
    }
  }
  if (retained.disposition === 'release_committed') {
    return {
      dispatchId,
      state: retained.resource.release_state === 'unknown' ? 'release_unknown' : 'release_pending',
      processAction: 'none',
      archive: archiveSummary(retained.resource),
      ...(retained.resource.release_error ? { lastError: retained.resource.release_error } : {}),
      recovery:
        'Terminal release was already committed and could not be changed to retained; inspect worker-show before taking further action.'
    }
  }
  return {
    dispatchId,
    state: 'retained',
    reason: 'user_requested',
    processAction: 'none',
    archive: archiveSummary(retained.resource)
  }
}

/** Why a retained row is held, for its receipt. */
export function retainedReason(resource: WorkerTerminalResourceRow): WorkerTerminalRetainedReason {
  if (resource.retained_reason) {
    return resource.retained_reason as WorkerTerminalRetainedReason
  }
  if (resource.ownership_state === 'user_owned') {
    return 'user_takeover'
  }
  return 'identity_unproven'
}

/**
 * The receipt of a release that did not make its own transition, from the row as it now is. Another
 * dispatch's custody (or no row) reads as such, never as that owner's state, hold or output.
 */
export function receiptForUnchangedRelease(
  dispatchId: string,
  row: WorkerTerminalResourceRow | null | undefined,
  processAction: WorkerReleaseReceipt['processAction'] = 'none'
): WorkerReleaseReceipt {
  if (!row || row.owner_dispatch_id !== dispatchId) {
    return {
      dispatchId,
      state: 'retained',
      reason: row ? 'ownership_transferred' : 'no_owned_resource',
      processAction,
      archive: null
    }
  }
  const archive = archiveSummary(row)
  if (row.release_state === 'released') {
    return { dispatchId, state: 'already_released', processAction, archive }
  }
  if (row.release_state === 'unknown') {
    const lastError = row.release_error ?? undefined
    const recovery = releaseUnknownRecovery(dispatchId)
    return { dispatchId, state: 'release_unknown', processAction, archive, lastError, recovery }
  }
  if (row.ownership_state === 'owned' && row.release_state === 'not_requested') {
    // Keep open, then Allow Auto-Close, with no new request: nothing is pending and no hold is recorded.
    return { dispatchId, state: 'retained', processAction, archive }
  }
  return { dispatchId, state: 'retained', reason: retainedReason(row), processAction, archive }
}

/**
 * Whether this dispatch's own release_unknown write landed. An owner-fenced write that was refused still
 * returns the row, which may be another owner's that is unknown for its own reasons.
 */
export function unknownWriteApplied(row: WorkerTerminalResourceRow, dispatchId: string): boolean {
  return row.owner_dispatch_id === dispatchId && row.release_state === 'unknown'
}

/**
 * A keep-open moved the revision after this release was admitted, and a newer release is durable. That
 * newer release may be an automatic one after Allow Auto-Close, so the text never claims a request.
 */
export function supersededReleaseRecovery(dispatchId: string): string {
  return `A newer release replaced this one and is pending. Inspect with: orca orchestration worker-show --dispatch ${dispatchId} --json`
}

/** This release's own request is still requested at its revision, but only a committed close may act here. */
export function pendingReleaseRecovery(dispatchId: string): string {
  return `A release request for this terminal is still pending; recovery will retry it after the next terminal inventory. Check with: orca orchestration worker-show --dispatch ${dispatchId} --json`
}

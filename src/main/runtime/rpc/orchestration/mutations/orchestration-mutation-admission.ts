import { isOrchestrationRetryRequestId } from '../../../../../shared/orchestration/orchestration-retry-request-id'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { retryNotReplayable } from '../../../orchestration/db/mutation-receipts/replay-only-request'
import { OrchestrationError } from '../../../orchestration/orchestration-error'

/** Validates method-specific request IDs and opens the orchestration DB without creating one on a replay miss. */
export function openMutationReceiptAccess(
  runtime: OrcaRuntimeService,
  method: string,
  requestId: string,
  requireExisting: boolean,
  callerFingerprintOverride?: string
): { db: OrchestrationDb; callerFingerprint: string } {
  if (method === 'agent.send' && !isOrchestrationRetryRequestId(requestId)) {
    throw new OrchestrationError(
      'invalid_argument',
      'Invalid orchestrationRequestId for `agent.send`: expected a UUID.'
    )
  }
  const db = requireExisting ? runtime.getExistingOrchestrationDb() : runtime.getOrchestrationDb()
  if (!db) {
    throw retryNotReplayable(requestId, 'receipt_absent')
  }
  const callerFingerprint =
    callerFingerprintOverride ??
    (requireExisting
      ? db.getLocalMutationCallerFingerprint()
      : db.getOrCreateLocalMutationCallerFingerprint())
  if (!callerFingerprint) {
    throw retryNotReplayable(requestId, 'receipt_absent')
  }
  return { db, callerFingerprint }
}

export function beginAtomicWorkerReceipt(
  db: OrchestrationDb,
  identity: { callerFingerprint: string; requestId: string; method: string; payloadHash: string },
  requireExisting: boolean
) {
  const row = db.getMutationReceipt(identity.callerFingerprint, identity.requestId)
  if (!row) {
    if (requireExisting) {
      throw retryNotReplayable(identity.requestId, 'receipt_absent')
    }
    return { disposition: 'started' as const }
  }
  if (row.method !== identity.method || row.payload_hash !== identity.payloadHash) {
    throw new OrchestrationError(
      'request_mismatch',
      `Mutation request ${identity.requestId} was already used with different input.`
    )
  }
  return { disposition: row.state, row }
}

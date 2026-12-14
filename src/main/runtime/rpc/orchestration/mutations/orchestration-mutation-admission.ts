import { isOrchestrationRetryRequestId } from '../../../../../shared/orchestration/orchestration-retry-request-id'
import { AGENT_CONVERSATION_REFUSAL_CODES as CODES } from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { OrchestrationDb } from '../../../orchestration/db/orchestration-db'
import { retryNotReplayable } from '../../../orchestration/db/mutation-receipts/replay-only-request'
import { OrchestrationError } from '../../../orchestration/orchestration-error'
import type { OrchestrationEntryCaller } from '../../../orchestration/addressing/orchestration-caller-identity'
import { hashCanonical, replayStableCallerParams } from './orchestration-mutation-receipt'
import { resolveAgentConversation } from '../../../agent-conversations/agent-conversation-address'
import { AgentConversationRefusal } from '../../../agent-conversations/agent-conversation-refusal'

/** Validates method-specific request IDs, opens the orchestration DB without creating one on a miss or cold refusal, and hashes the request. */
export async function openMutationReceiptAccess(
  runtime: OrcaRuntimeService,
  method: string,
  params: unknown,
  requestId: string,
  requireExisting: boolean,
  callerFingerprintOverride?: string,
  caller?: OrchestrationEntryCaller
): Promise<{ db: OrchestrationDb; callerFingerprint: string; basePayloadHash: string }> {
  if (method === 'agent.send' && !isOrchestrationRetryRequestId(requestId)) {
    throw new OrchestrationError(
      'invalid_argument',
      'Invalid orchestrationRequestId for `agent.send`: expected a UUID.'
    )
  }
  const existingDb = runtime.getExistingOrchestrationDbForReceipts()
  if (!existingDb && requireExisting) {
    throw retryNotReplayable(requestId, 'receipt_absent')
  }
  if (!existingDb && method === 'agent.send') {
    await refuseUnsupportedFreshAgentSend(runtime, params)
  }
  const db = existingDb ?? runtime.getOrchestrationDbForReceipts()
  const callerFingerprint =
    callerFingerprintOverride ??
    (requireExisting
      ? db.getLocalMutationCallerFingerprint()
      : db.getOrCreateLocalMutationCallerFingerprint())
  if (!callerFingerprint) {
    throw retryNotReplayable(requestId, 'receipt_absent')
  }
  const hashFor = (hashedCaller?: OrchestrationEntryCaller): string =>
    hashCanonical({
      method,
      params: replayStableCallerParams(runtime, params, hashedCaller, method)
    })
  if (method === 'agent.send' && caller?.orcaSessionId && requireExisting) {
    // Why: hosts that did not verify a sending session stored its receipt without one in the hash.
    const unboundHash = hashFor()
    if (db.getMutationReceipt(callerFingerprint, requestId)?.payload_hash === unboundHash) {
      return { db, callerFingerprint, basePayloadHash: unboundHash }
    }
  }
  return { db, callerFingerprint, basePayloadHash: hashFor(caller) }
}

async function refuseUnsupportedFreshAgentSend(
  runtime: OrcaRuntimeService,
  params: unknown
): Promise<void> {
  const id =
    typeof params === 'object' && params !== null && 'id' in params && typeof params.id === 'string'
      ? params.id
      : ''
  const resolved = await resolveAgentConversation(runtime, id)
  if (resolved.kind === 'terminal') {
    throw new AgentConversationRefusal(
      CODES.terminalUnsupported,
      `Agent ${resolved.orcaSessionId} is a terminal agent. This Orca host can't send to terminal agents by ID yet; message it with \`orca orchestration send\` to its terminal handle, which \`orca agent show\` lists. Nothing was sent.`
    )
  }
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

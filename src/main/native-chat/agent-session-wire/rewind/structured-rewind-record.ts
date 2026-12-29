import type { AgentSessionRecordStore } from '../../../runtime/agent-session/records/agent-session-record-store'
import type { AgentSessionRewindRecord } from '#shared/agent-session/lifecycle/rewind/agent-session-rewind'
import type { RewindRecoveryDeps } from './structured-rewind-recovery'
import { rewindRefusal } from './structured-rewind-refusal'

export function persistRewindRecord(
  store: AgentSessionRecordStore,
  sessionId: string,
  fence: number,
  rewind: AgentSessionRewindRecord
): Promise<unknown> {
  // Drop legacy copied history; the retained journal remains authoritative.
  const { retained: _retained, hydrationVerified: _hydrationVerified, ...current } = rewind
  if (current.phase === 'refused') {
    delete current.providerRevert
    if (current.providerFork) {
      const { coverage: _coverage, ...fork } = current.providerFork
      current.providerFork = fork
    }
  }
  return store.updateRecord(sessionId, { kind: 'rewind', fence, rewind: current })
}

/** Refuse rewinds that never ran (pre-fork Claude, interrupted portable, stale journal-only); propagate phase-save failures and warn only if ledger settlement fails afterwards. */
export async function settleUnranRewind(
  { store, logger }: RewindRecoveryDeps,
  sessionId: string,
  fence: number,
  rewind: AgentSessionRewindRecord,
  reason: 'unsupported' | 'provider-refused',
  recordOutcome = true
): Promise<void> {
  const refusal = rewindRefusal(reason).refusal
  await persistRewindRecord(store, sessionId, fence, { ...rewind, phase: 'refused', reason })
  if (!recordOutcome) {
    return
  }
  try {
    await store.recordOperationOutcome({
      callerKey: rewind.callerKey,
      operationId: rewind.operationId,
      outcome: { status: 'failed', code: refusal.code, rewindReason: reason }
    })
  } catch (error) {
    logger.warn('a pending rewind that never ran was not settled', {
      scope: 'rewind-unsupported-settlement',
      sessionId,
      operationId: rewind.operationId,
      error
    })
  }
}

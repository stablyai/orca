/** Decode stored Claude/Codex typed handles and legacy leases without changing what older builds can read. */

import {
  leaseCarriesLegacyHandoffValues,
  normalizeLegacyHandoffLease,
  type PersistedAgentSessionRecord,
  type PersistedAgentSessionObservationLease
} from '../leases/agent-session-legacy-handoff-lease'
import {
  decodePersistedAgentSessionProviderHandleChain,
  encodePersistedAgentSessionProviderHandleChain
} from '../provider-handles/agent-session-provider-handle'
import { isAgentSessionLastTurn } from './agent-session-last-turn'
import type { AgentSessionDeathEvidence } from '../leases/agent-session-death-evidence'
import type { AgentSessionRecord } from '../agent-session-record'

// Older builds accept only exit-observed, pid-absent and identity-mismatch and set aside any other
// row, so a delivered kill is stored as the absent pid their restart probe would itself record.
const KILL_DELIVERY_MARKER = 'kill'

const DIGEST = /^[a-f0-9]{64}$/

type PersistedDeathEvidence = AgentSessionDeathEvidence & { delivery?: unknown }

function encodeDeathEvidence(
  evidence: AgentSessionDeathEvidence | null
): PersistedDeathEvidence | null {
  return evidence?.kind === 'kill-delivered'
    ? { ...evidence, kind: 'pid-absent', delivery: KILL_DELIVERY_MARKER }
    : evidence
}

/** Only the exact stored pair means a delivered kill; any other marker is dropped unread. */
function decodeDeathEvidence(
  evidence: PersistedDeathEvidence | null
): AgentSessionDeathEvidence | null {
  if (!evidence || !Object.hasOwn(evidence, 'delivery')) {
    return evidence
  }
  const { delivery, ...rest } = evidence
  return delivery === KILL_DELIVERY_MARKER && rest.kind === 'pid-absent'
    ? { ...rest, kind: 'kill-delivered' }
    : rest
}

/** Report decode changes needing writeback; handle encoding alone is unchanged across builds and needs none. */
export function decodePersistedAgentSessionRecord<L extends PersistedAgentSessionObservationLease>(
  record: Omit<PersistedAgentSessionRecord, 'lease'> & { lease: L }
) {
  const providerHandleChain = decodePersistedAgentSessionProviderHandleChain(
    record.providerHandleChain
  )
  if (!providerHandleChain) {
    throw new Error('agent_session_provider_handle_invalid')
  }
  const {
    sleptAt,
    reopenedAt,
    lastTurn,
    instructionsKey,
    botHomeDigests,
    asyncQuestionsSkippedThrough: skipped,
    pendingProviderSwitch: _retiredPendingProviderSwitch,
    ...rest
  }: typeof record & { pendingProviderSwitch?: unknown } = record
  const validSleep = typeof sleptAt === 'number' && Number.isFinite(sleptAt) && sleptAt > 0
  const validReopen =
    typeof reopenedAt === 'number' && Number.isFinite(reopenedAt) && reopenedAt > 0
  const validKey =
    typeof instructionsKey === 'string' &&
    instructionsKey.length > 0 &&
    instructionsKey.length <= 128
  const validHome =
    botHomeDigests &&
    typeof botHomeDigests.soul === 'string' &&
    DIGEST.test(botHomeDigests.soul) &&
    typeof botHomeDigests.memory === 'string' &&
    DIGEST.test(botHomeDigests.memory)
  const lease = normalizeLegacyHandoffLease(record.lease)
  return {
    record: {
      ...rest,
      ...(validSleep ? { sleptAt } : {}),
      ...(validReopen ? { reopenedAt } : {}),
      ...(validKey ? { instructionsKey } : {}),
      ...(validHome
        ? { botHomeDigests: { soul: botHomeDigests.soul, memory: botHomeDigests.memory } }
        : {}),
      ...(isAgentSessionLastTurn(lastTurn) ? { lastTurn } : {}),
      ...(typeof skipped === 'string' && skipped ? { asyncQuestionsSkippedThrough: skipped } : {}),
      providerHandleChain,
      lease: { ...lease, deathEvidence: decodeDeathEvidence(lease.deathEvidence) }
    },
    normalized:
      leaseCarriesLegacyHandoffValues(record.lease) ||
      (sleptAt !== undefined && !validSleep) ||
      (reopenedAt !== undefined && !validReopen) ||
      (instructionsKey !== undefined && !validKey) ||
      (botHomeDigests !== undefined && !validHome) ||
      Object.hasOwn(record, 'pendingProviderSwitch')
  }
}

/** The record as a row stores it; Claude and Codex handles and death evidence keep the forms older builds read. */
export function encodeAgentSessionRecord(record: AgentSessionRecord): PersistedAgentSessionRecord {
  return {
    ...record,
    lease: { ...record.lease, deathEvidence: encodeDeathEvidence(record.lease.deathEvidence) },
    providerHandleChain: encodePersistedAgentSessionProviderHandleChain(record.providerHandleChain)
  }
}

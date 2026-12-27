/** Decode stored handles and legacy leases; explicit account pins require a compatible reader. */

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
import type { AgentSessionBotContextKeys, AgentSessionRecord } from '../agent-session-record'
import {
  AGENT_SESSION_RECORD_SCHEMA_VERSION,
  CLAUDE_PINNED_RECORD_SCHEMA_VERSION
} from '../agent-session-record'

// Older builds accept only exit-observed, pid-absent and identity-mismatch and set aside any other
// row, so a delivered kill is stored as the absent pid their restart probe would itself record.
const KILL_DELIVERY_MARKER = 'kill'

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

const isKey = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 128

function decodeBotContextKeys(value: unknown): AgentSessionBotContextKeys | undefined {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return undefined
  }
  const out: AgentSessionBotContextKeys = {}
  for (const [k, v] of Object.entries(value)) {
    if (
      (k === 'soul' ||
        k === 'memory' ||
        k === 'recentChats' ||
        k === 'idleItems' ||
        k === 'personTurns') &&
      v !== undefined
    ) {
      if (!isKey(v)) {
        return undefined
      }
      out[k] = v
    }
  }
  return Object.keys(out).length > 0 ? out : undefined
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
    openedInstructionsKey,
    botContextKeys: rawContextKeys,
    asyncQuestionsSkippedThrough: skipped,
    pendingProviderSwitch: _retiredPendingProviderSwitch,
    ...rest
  }: typeof record & { pendingProviderSwitch?: unknown } = record
  const validSleep = typeof sleptAt === 'number' && Number.isFinite(sleptAt) && sleptAt > 0
  const validReopen =
    typeof reopenedAt === 'number' && Number.isFinite(reopenedAt) && reopenedAt > 0
  const validKey = isKey(instructionsKey)
  const validOpenedKey = isKey(openedInstructionsKey)
  const botContextKeys = decodeBotContextKeys(rawContextKeys)
  const lease = normalizeLegacyHandoffLease(record.lease)
  return {
    record: {
      ...rest,
      schemaVersion: AGENT_SESSION_RECORD_SCHEMA_VERSION,
      ...(validSleep ? { sleptAt } : {}),
      ...(validReopen ? { reopenedAt } : {}),
      ...(validKey ? { instructionsKey } : {}),
      ...(validOpenedKey ? { openedInstructionsKey } : {}),
      ...(botContextKeys ? { botContextKeys } : {}),
      ...(isAgentSessionLastTurn(lastTurn) ? { lastTurn } : {}),
      ...(typeof skipped === 'string' && skipped ? { asyncQuestionsSkippedThrough: skipped } : {}),
      providerHandleChain,
      lease: { ...lease, deathEvidence: decodeDeathEvidence(lease.deathEvidence) }
    },
    normalized:
      (record.claudeAccount !== undefined &&
        record.schemaVersion !== CLAUDE_PINNED_RECORD_SCHEMA_VERSION) ||
      leaseCarriesLegacyHandoffValues(record.lease) ||
      (sleptAt !== undefined && !validSleep) ||
      (reopenedAt !== undefined && !validReopen) ||
      (instructionsKey !== undefined && !validKey) ||
      (openedInstructionsKey !== undefined && !validOpenedKey) ||
      (rawContextKeys !== undefined && botContextKeys === undefined) ||
      Object.hasOwn(record, 'pendingProviderSwitch')
  }
}

/** Keep legacy encodings; explicit Claude pins fence out readers that cannot enforce them. */
export function encodeAgentSessionRecord(record: AgentSessionRecord): PersistedAgentSessionRecord {
  return {
    ...record,
    // Old readers refuse this row instead of silently ignoring its account requirement.
    schemaVersion: record.claudeAccount
      ? CLAUDE_PINNED_RECORD_SCHEMA_VERSION
      : record.schemaVersion,
    lease: { ...record.lease, deathEvidence: encodeDeathEvidence(record.lease.deathEvidence) },
    providerHandleChain: encodePersistedAgentSessionProviderHandleChain(record.providerHandleChain)
  }
}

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
import {
  isAgentSessionProviderHandleField,
  isStructuredAgentId
} from '../provider-handles/agent-session-provider-handle-encoding'
import { isAgentSessionLastTurn } from './agent-session-last-turn'
import type { AgentSessionDeathEvidence } from '../leases/agent-session-death-evidence'
import type { AgentSessionBotContextKeys, AgentSessionRecord } from '../agent-session-record'

export type AgentSessionPastConversation = NonNullable<
  AgentSessionRecord['pastConversations']
>[number]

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

const isPastConversation = (value: unknown): value is AgentSessionPastConversation =>
  typeof value === 'object' &&
  value !== null &&
  'provider' in value &&
  isStructuredAgentId(value.provider) &&
  'nativeId' in value &&
  isAgentSessionProviderHandleField(value.nativeId)

function decodePastConversations(value: unknown): AgentSessionPastConversation[] | undefined {
  const valid = Array.isArray(value) ? value.filter(isPastConversation) : []
  if (Array.isArray(value) && valid.length === value.length) {
    return valid.length > 0 ? value : undefined
  }
  return valid.length > 0 ? valid : undefined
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
    pastConversations: rawPastConversations,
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
  const pastConversations =
    rawPastConversations === undefined ? undefined : decodePastConversations(rawPastConversations)
  const lease = normalizeLegacyHandoffLease(record.lease)
  return {
    record: {
      ...rest,
      ...(validSleep ? { sleptAt } : {}),
      ...(validReopen ? { reopenedAt } : {}),
      ...(validKey ? { instructionsKey } : {}),
      ...(validOpenedKey ? { openedInstructionsKey } : {}),
      ...(botContextKeys ? { botContextKeys } : {}),
      ...(pastConversations ? { pastConversations } : {}),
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
      (openedInstructionsKey !== undefined && !validOpenedKey) ||
      (rawContextKeys !== undefined && botContextKeys === undefined) ||
      (rawPastConversations !== undefined && pastConversations !== rawPastConversations) ||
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

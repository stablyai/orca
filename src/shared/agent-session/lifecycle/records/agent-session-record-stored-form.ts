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
        k === 'personTurns' ||
        k === 'readThrough') &&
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

export const isAgentSessionPastConversation = (
  value: unknown
): value is AgentSessionPastConversation =>
  typeof value === 'object' &&
  value !== null &&
  'provider' in value &&
  isStructuredAgentId(value.provider) &&
  'nativeId' in value &&
  isAgentSessionProviderHandleField(value.nativeId)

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
    pastConversations: _savedInOwnRows,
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
  const legacyVibeAuto = record.provider === 'mistral-vibe' && record.permissionMode === 'auto'
  return {
    record: {
      ...rest,
      ...(record.provider === 'mistral-vibe' && record.permissionMode === 'smart-approve'
        ? { permissionMode: 'auto' }
        : legacyVibeAuto
          ? { permissionMode: 'ask' }
          : {}),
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
      legacyVibeAuto ||
      leaseCarriesLegacyHandoffValues(record.lease) ||
      (sleptAt !== undefined && !validSleep) ||
      (reopenedAt !== undefined && !validReopen) ||
      (instructionsKey !== undefined && !validKey) ||
      (openedInstructionsKey !== undefined && !validOpenedKey) ||
      (rawContextKeys !== undefined && botContextKeys === undefined) ||
      Object.hasOwn(record, 'pendingProviderSwitch')
  }
}

/** The record as a row stores it; Claude and Codex handles and death evidence keep the forms older builds read. */
export function encodeAgentSessionRecord({
  pastConversations: _savedInOwnRows,
  ...record
}: AgentSessionRecord): PersistedAgentSessionRecord {
  return {
    ...record,
    // Distinguish explicit Smart from old Auto rows that previously resolved to Ask.
    ...(record.provider === 'mistral-vibe' && record.permissionMode === 'auto'
      ? { permissionMode: 'smart-approve' }
      : {}),
    lease: { ...record.lease, deathEvidence: encodeDeathEvidence(record.lease.deathEvidence) },
    providerHandleChain: encodePersistedAgentSessionProviderHandleChain(record.providerHandleChain)
  }
}

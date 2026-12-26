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

// Older hosts discard all context keys if any known key exceeds 128 characters. They ignore extra keys.
function legacyIdleSuffix(receipts: string): string | undefined {
  // At most 24 [item number, "e<event id>"] pairs, even with 16-digit IDs.
  if (
    receipts.length <= 128 ||
    receipts.length > 1024 ||
    !/^\[\[[1-9]\d{0,15},"e?\d{1,16}"\](?:,\[[1-9]\d{0,15},"e?\d{1,16}"\]){0,23}\]$/.test(receipts)
  ) {
    return undefined
  }
  const start = receipts.indexOf(',[', receipts.length - 128)
  return `[${receipts.slice(start + 1)}`
}

function storedBotContextKeys(
  keys: AgentSessionBotContextKeys
): AgentSessionBotContextKeys & { idleItemsV2?: string } {
  const raw = keys.idleItems
  if (!raw || raw.length <= 128) {
    return keys
  }
  const suffix = legacyIdleSuffix(raw)
  return suffix ? { ...keys, idleItems: suffix, idleItemsV2: raw } : { ...keys, idleItems: '[]' }
}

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
  const full = 'idleItemsV2' in value ? value.idleItemsV2 : undefined
  if (out.idleItems && typeof full === 'string' && legacyIdleSuffix(full) === out.idleItems) {
    out.idleItems = full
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
  return {
    record: {
      ...rest,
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
    ...(record.botContextKeys
      ? { botContextKeys: storedBotContextKeys(record.botContextKeys) }
      : {}),
    lease: { ...record.lease, deathEvidence: encodeDeathEvidence(record.lease.deathEvidence) },
    providerHandleChain: encodePersistedAgentSessionProviderHandleChain(record.providerHandleChain)
  }
}

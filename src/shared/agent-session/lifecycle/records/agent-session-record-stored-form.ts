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
import { isOrcaSessionId } from '../../identity/orca-session-address'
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
    launchedByAgent: rawLaunchedByAgent,
    parentSessionId: rawParentSessionId,
    ephemeral: rawEphemeral,
    pastConversations: _savedInOwnRows,
    asyncQuestionsSkippedThrough: skipped,
    pendingProviderSwitch: _retiredPendingProviderSwitch,
    ...rest
  }: typeof record & {
    pendingProviderSwitch?: unknown
    launchedByAgent?: unknown
    parentSessionId?: unknown
    ephemeral?: unknown
  } = record
  const validSleep = typeof sleptAt === 'number' && Number.isFinite(sleptAt) && sleptAt > 0
  const validReopen =
    typeof reopenedAt === 'number' && Number.isFinite(reopenedAt) && reopenedAt > 0
  const validKey = isKey(instructionsKey)
  const validOpenedKey = isKey(openedInstructionsKey)
  const botContextKeys = decodeBotContextKeys(rawContextKeys)
  const launchedByAgent = rawLaunchedByAgent === true ? (true as const) : undefined
  const parentSessionId =
    typeof rawParentSessionId === 'string' && isOrcaSessionId(rawParentSessionId)
      ? rawParentSessionId
      : undefined
  const ephemeral = rawEphemeral === true ? (true as const) : undefined
  const lease = normalizeLegacyHandoffLease(record.lease)
  return {
    record: {
      ...rest,
      ...(validSleep ? { sleptAt } : {}),
      ...(validReopen ? { reopenedAt } : {}),
      ...(validKey ? { instructionsKey } : {}),
      ...(validOpenedKey ? { openedInstructionsKey } : {}),
      ...(botContextKeys ? { botContextKeys } : {}),
      ...(launchedByAgent ? { launchedByAgent } : {}),
      ...(parentSessionId ? { parentSessionId } : {}),
      ...(ephemeral ? { ephemeral } : {}),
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
      (rawLaunchedByAgent !== undefined && launchedByAgent === undefined) ||
      (rawParentSessionId !== undefined && parentSessionId === undefined) ||
      (rawEphemeral !== undefined && ephemeral === undefined) ||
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
    lease: { ...record.lease, deathEvidence: encodeDeathEvidence(record.lease.deathEvidence) },
    providerHandleChain: encodePersistedAgentSessionProviderHandleChain(record.providerHandleChain)
  }
}

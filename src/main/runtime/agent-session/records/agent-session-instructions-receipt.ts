// The receipt that a provider context holds the host's current instructions, written only once the
// agent took the turn that carried them, by the owner that sent them, into the same context.
import type {
  AgentSessionBotContextKeys,
  AgentSessionRecord
} from '#shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionProviderHandleChainHead,
  type AgentSessionProviderHandleLink
} from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleRoot } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'

export type AgentSessionLaunchedInstructions = {
  key: string
  rebuilt: boolean
  botContextKeys?: AgentSessionBotContextKeys
}

const sameKeys = (a?: AgentSessionBotContextKeys, b?: AgentSessionBotContextKeys): boolean =>
  a?.soul === b?.soul &&
  a?.memory === b?.memory &&
  a?.recentChats === b?.recentChats &&
  a?.idleItems === b?.idleItems &&
  a?.personTurns === b?.personTurns &&
  a?.readThrough === b?.readThrough &&
  a?.sharedLessons === b?.sharedLessons

/** Which provider context a record names: a /clear, a rewind or another provider conversation (a
 *  new handle root; a moved resume cursor is the same one) starts another. */
export function agentSessionInstructionsContext(record: AgentSessionRecord): string {
  const head = agentSessionProviderHandleChainHead(record.providerHandleChain)
  return JSON.stringify([
    head ? agentSessionProviderHandleRoot(head.handle) : null,
    record.providerContextBoundary?.operationId ?? null,
    record.rewind?.operationId ?? null,
    record.rewind?.phase ?? null
  ])
}

export type AgentSessionInstructionsReceipt = {
  sessionId: string
  fence: number
  /** The key the turn sent, taken when it was planned. */
  key?: string
  /** Keys of home files and recent-chats digest this turn vouches for. */
  botContextKeys?: AgentSessionBotContextKeys
  /** `agentSessionInstructionsContext` when the turn was planned. */
  context: string
}

/** Unchanged when another owner holds the session or its context changed since the turn was planned. */
export function recordAgentSessionInstructionsKey(
  record: AgentSessionRecord,
  receipt: AgentSessionInstructionsReceipt
): AgentSessionRecord {
  const { lease } = record
  const instructionsKey = receipt.key ?? record.instructionsKey
  const botContextKeys = receipt.botContextKeys
    ? { ...record.botContextKeys, ...receipt.botContextKeys }
    : record.botContextKeys
  if (
    lease.runtimeFence !== receipt.fence ||
    lease.claimStatus !== 'live' ||
    agentSessionInstructionsContext(record) !== receipt.context ||
    (instructionsKey === record.instructionsKey && sameKeys(botContextKeys, record.botContextKeys))
  ) {
    return record
  }
  return {
    ...record,
    ...(instructionsKey !== undefined ? { instructionsKey } : {}),
    ...(botContextKeys !== undefined ? { botContextKeys } : {})
  }
}

/** A confirmed open's receipt: an agent that rebuilds its prompt, or a new conversation, was given the
 *  launch's instructions; a resumed one keeps what the record already says. */
export function withOpenedAgentSessionInstructionsKey(
  record: AgentSessionRecord,
  launched: AgentSessionLaunchedInstructions | null | undefined,
  opened: Pick<AgentSessionProviderHandleLink, 'origin'>
): AgentSessionRecord {
  if (!launched) {
    return record
  }
  if (!launched.rebuilt && opened.origin !== 'created') {
    // A compaction can swap in this launch's prompt (Claude, Codex, Hermes), so neither is certain.
    const { openedInstructionsKey, ...rest } = record
    return openedInstructionsKey && openedInstructionsKey !== launched.key ? rest : record
  }
  const kept = opened.origin === 'created' ? undefined : record.botContextKeys
  const botContextKeys = launched.botContextKeys
    ? {
        ...(kept?.recentChats ? { recentChats: kept.recentChats } : {}),
        ...(kept?.idleItems ? { idleItems: kept.idleItems } : {}),
        ...(kept?.personTurns ? { personTurns: kept.personTurns } : {}),
        ...(kept?.readThrough ? { readThrough: kept.readThrough } : {}),
        ...(kept?.sharedLessons ? { sharedLessons: kept.sharedLessons } : {}),
        ...launched.botContextKeys
      }
    : kept
  const { botContextKeys: _prev, ...rest } = record
  return {
    ...rest,
    instructionsKey: launched.key,
    openedInstructionsKey: launched.key,
    ...(botContextKeys ? { botContextKeys } : {})
  }
}

/** A context the record no longer vouches for: the next confirmed start or taken update sets it again. */
export function withoutAgentSessionInstructionsKey(record: AgentSessionRecord): AgentSessionRecord {
  const {
    instructionsKey: _dropped,
    openedInstructionsKey: _droppedOpened,
    botContextKeys: _droppedContext,
    ...rest
  } = record
  return rest
}

const UNKNOWN_SHARED_LESSONS_KEY = '?'

const hasConfirmedBotContextKeys = (keys?: AgentSessionBotContextKeys): boolean =>
  keys !== undefined &&
  Object.entries(keys).some(
    ([key, value]) =>
      value !== undefined && (key !== 'sharedLessons' || value !== UNKNOWN_SHARED_LESSONS_KEY)
  )

/** Compaction keeps the agent's own prompt but may drop or keep an update a message carried, so a
 *  context that was given one is unknown. */
export function withCompactedAgentSessionContext(
  record: AgentSessionRecord,
  fence?: number
): AgentSessionRecord {
  const { instructionsKey, openedInstructionsKey, botContextKeys } = record
  const heldKey = instructionsKey === openedInstructionsKey ? instructionsKey : undefined
  // Preserve durable unknown lesson evidence when the session previously held shared lessons.
  const nextContextKeys: AgentSessionBotContextKeys | undefined = botContextKeys?.sharedLessons
    ? { sharedLessons: UNKNOWN_SHARED_LESSONS_KEY }
    : undefined
  if (
    (sameKeys(botContextKeys, nextContextKeys) && instructionsKey === heldKey) ||
    (fence !== undefined && record.lease.runtimeFence !== fence)
  ) {
    return record
  }
  const { instructionsKey: _instructions, botContextKeys: _context, ...rest } = record
  return {
    ...rest,
    ...(heldKey ? { instructionsKey: heldKey } : {}),
    ...(nextContextKeys ? { botContextKeys: nextContextKeys } : {})
  }
}

/** Merge what the agent is now known to hold into receipts it already has. */
export function recordAgentSessionBotContextKeys(
  record: AgentSessionRecord,
  botContextKeys: AgentSessionBotContextKeys,
  instructionsKey = record.instructionsKey
): AgentSessionRecord {
  const next = hasConfirmedBotContextKeys(record.botContextKeys)
    ? { ...record.botContextKeys, ...botContextKeys }
    : record.botContextKeys
  const rules = record.instructionsKey === undefined ? undefined : instructionsKey
  return sameKeys(next, record.botContextKeys) && rules === record.instructionsKey
    ? record
    : {
        ...record,
        ...(next ? { botContextKeys: next } : {}),
        ...(rules === undefined ? {} : { instructionsKey: rules })
      }
}

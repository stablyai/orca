// The receipt that a provider context holds the host's current instructions, written only once the
// agent took the turn that carried them, by the owner that sent them, into the same context.
import type {
  AgentSessionBotContextKeys,
  AgentSessionBotContextKeysPatch,
  AgentSessionRecord,
  BotContextKey
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionProviderHandleChainHead,
  type AgentSessionProviderHandleLink
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleRoot } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'

export type AgentSessionLaunchedInstructions = {
  key: string
  rebuilt: boolean
  botContextKeys?: AgentSessionBotContextKeys
}

const BOT_CONTEXT_KEY_NAMES: readonly BotContextKey[] = [
  'soul',
  'memory',
  'recentChats',
  'idleItems',
  'personTurns'
]

function mergeBotContextKeys(
  base: AgentSessionBotContextKeys | undefined,
  patch: AgentSessionBotContextKeysPatch | undefined
): AgentSessionBotContextKeys | undefined {
  const next = { ...base }
  for (const key of BOT_CONTEXT_KEY_NAMES) {
    const value = patch?.[key]
    if (value === null) {
      delete next[key]
    } else if (value !== undefined) {
      next[key] = value
    }
  }
  return BOT_CONTEXT_KEY_NAMES.some((key) => next[key] !== undefined) ? next : undefined
}

const sameKeys = (a?: AgentSessionBotContextKeys, b?: AgentSessionBotContextKeys): boolean =>
  a?.soul === b?.soul &&
  a?.memory === b?.memory &&
  a?.recentChats === b?.recentChats &&
  a?.idleItems === b?.idleItems &&
  a?.personTurns === b?.personTurns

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
  botContextKeys?: AgentSessionBotContextKeysPatch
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
    ? mergeBotContextKeys(record.botContextKeys, receipt.botContextKeys)
    : record.botContextKeys
  if (
    lease.runtimeFence !== receipt.fence ||
    lease.claimStatus !== 'live' ||
    agentSessionInstructionsContext(record) !== receipt.context ||
    (instructionsKey === record.instructionsKey && sameKeys(botContextKeys, record.botContextKeys))
  ) {
    return record
  }
  const { botContextKeys: _previous, ...rest } = record
  return {
    ...rest,
    ...(instructionsKey !== undefined ? { instructionsKey } : {}),
    ...(botContextKeys !== undefined ? { botContextKeys } : {})
  }
}

/** A confirmed open's receipt: an agent that rebuilds its prompt, or a new conversation, was given the
 *  launch's instructions; a resumed one keeps what the record already says. */
export function withOpenedAgentSessionInstructionsKey(
  record: AgentSessionRecord,
  launched: AgentSessionLaunchedInstructions | null | undefined,
  opened: AgentSessionProviderHandleLink
): AgentSessionRecord {
  if (!launched || (!launched.rebuilt && opened.origin !== 'created')) {
    return record
  }
  const kept = opened.origin === 'created' ? undefined : record.botContextKeys
  const botContextKeys = launched.botContextKeys
    ? mergeBotContextKeys(
        {
          ...(kept?.recentChats ? { recentChats: kept.recentChats } : {}),
          ...(kept?.idleItems ? { idleItems: kept.idleItems } : {}),
          ...(kept?.personTurns ? { personTurns: kept.personTurns } : {})
        },
        launched.botContextKeys
      )
    : kept
  const { botContextKeys: _prev, ...rest } = record
  return { ...rest, instructionsKey: launched.key, ...(botContextKeys ? { botContextKeys } : {}) }
}

/** A context the record no longer vouches for: the next confirmed start or taken update sets it again. */
export function withoutAgentSessionInstructionsKey(record: AgentSessionRecord): AgentSessionRecord {
  const { instructionsKey: _dropped, botContextKeys: _droppedContext, ...rest } = record
  return rest
}

/** Compaction drops earlier messages carrying home-file updates; clear only those keys. */
export function withoutAgentSessionBotContextKeys(
  record: AgentSessionRecord,
  fence?: number
): AgentSessionRecord {
  if (!record.botContextKeys || (fence !== undefined && record.lease.runtimeFence !== fence)) {
    return record
  }
  const { botContextKeys: _dropped, ...rest } = record
  return rest
}

/** Merge self-edited home file keys into an already-receipted context. */
export function recordAgentSessionBotContextKeys(
  record: AgentSessionRecord,
  botContextKeys: AgentSessionBotContextKeysPatch
): AgentSessionRecord {
  if (!record.botContextKeys) {
    return record
  }
  const next = mergeBotContextKeys(record.botContextKeys, botContextKeys)
  if (sameKeys(next, record.botContextKeys)) {
    return record
  }
  const { botContextKeys: _previous, ...rest } = record
  return { ...rest, ...(next !== undefined ? { botContextKeys: next } : {}) }
}

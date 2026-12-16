// The receipt that a provider context holds the host's current instructions, written only once the
// agent took the turn that carried them, by the owner that sent them, into the same context.
import type {
  BotHomeDigests,
  AgentSessionRecord
} from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionProviderHandleChainHead,
  type AgentSessionProviderHandleLink
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { agentSessionProviderHandleRoot } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'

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

export type AgentSessionLaunchedInstructions = {
  key: string
  rebuilt: boolean
  botHomeDigests?: BotHomeDigests
}

export function sameBotHomeDigests(a?: BotHomeDigests, b?: BotHomeDigests): boolean {
  return a?.soul === b?.soul && a?.memory === b?.memory
}

export type AgentSessionInstructionsReceipt = {
  sessionId: string
  fence: number
  /** The key the turn sent, taken when it was planned. */
  key?: string
  botHomeDigests?: BotHomeDigests
  /** A late turn end must not overwrite the next turn's receipt. */
  expectedHomeDigests?: BotHomeDigests | null
  /** `agentSessionInstructionsContext` when the turn was planned. */
  context: string
}

/** Unchanged when another owner holds the session or its context changed since the turn was planned. */
export function recordAgentSessionInstructionsKey(
  record: AgentSessionRecord,
  receipt: AgentSessionInstructionsReceipt
): AgentSessionRecord {
  const { lease } = record
  const keyChanged = receipt.key !== undefined && receipt.key !== record.instructionsKey
  const homeChanged =
    receipt.botHomeDigests && !sameBotHomeDigests(record.botHomeDigests, receipt.botHomeDigests)
  if (!keyChanged && !homeChanged) {
    return record
  }
  if (
    record.sessionId !== receipt.sessionId ||
    lease.runtimeFence !== receipt.fence ||
    lease.claimStatus !== 'live' ||
    agentSessionInstructionsContext(record) !== receipt.context ||
    (receipt.expectedHomeDigests !== undefined &&
      !sameBotHomeDigests(record.botHomeDigests, receipt.expectedHomeDigests ?? undefined))
  ) {
    return record
  }
  return {
    ...record,
    ...(receipt.key !== undefined ? { instructionsKey: receipt.key } : {}),
    ...(receipt.botHomeDigests ? { botHomeDigests: receipt.botHomeDigests } : {})
  }
}

/** A confirmed open's receipt: an agent that rebuilds its prompt, or a new conversation, was given the
 *  launch's instructions; a resumed one keeps what the record already says. */
export function withOpenedAgentSessionInstructionsKey(
  record: AgentSessionRecord,
  launched: AgentSessionLaunchedInstructions | null | undefined,
  opened: AgentSessionProviderHandleLink
): AgentSessionRecord {
  return launched && (launched.rebuilt || opened.origin === 'created')
    ? {
        ...record,
        instructionsKey: launched.key,
        ...(launched.botHomeDigests ? { botHomeDigests: launched.botHomeDigests } : {})
      }
    : record
}

/** A context the record no longer vouches for: the next confirmed start or taken update sets it again. */
export function withoutAgentSessionInstructionsKey(record: AgentSessionRecord): AgentSessionRecord {
  const { instructionsKey: _dropped, botHomeDigests: _home, ...rest } = record
  return rest
}

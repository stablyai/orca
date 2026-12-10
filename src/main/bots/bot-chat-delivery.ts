import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import {
  agentSessionSendBodyFingerprint,
  type StructuredAgentSessionTargetSelection
} from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  sendAgentTurn,
  type StructuredAgentTurnHost,
  type StructuredSessionTurnOutcome
} from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import type { TookOverNotice } from '../../shared/native-chat/took-over-notice'
import {
  assertBotRunWanted,
  botMessageBody,
  botRunAdmission,
  type BotRunFields
} from './bot-run-message-body'
import type { BotChatHost } from './bot-chat-session'

export { botMessageBody, type BotRunFields } from './bot-run-message-body'

/** Who a bot chat's message is from: absent, a person; else another agent, or one of Orca's own turns. */
export type BotChatSender =
  | AgentMessageSource
  | 'bot-created'
  | 'card-answer'
  | { kind: 'took-over'; tookOver: TookOverNotice }

export type Delivered = {
  sessionId: string
  outcome: StructuredSessionTurnOutcome
  fingerprint: string
}

/** Sends one bot chat turn into `sessionId`, as the sender `from` names. */
export const deliver = async (
  host: Pick<BotChatHost, 'deps'>,
  /** Sends the turn; the lock is released once it is admitted. */
  turnHost: StructuredAgentTurnHost,
  botId: string,
  sessionId: string,
  text: string,
  from?: BotChatSender,
  run?: BotRunFields,
  targetSelection?: StructuredAgentSessionTargetSelection
): Promise<Delivered> => {
  const sender =
    from === 'bot-created' || from === 'card-answer'
      ? { origin: from }
      : from?.kind === 'took-over'
        ? { origin: 'took-over' as const, tookOver: from.tookOver }
        : from
          ? { from }
          : {}
  const body = { ...botMessageBody(text, run), ...sender }
  const operationId = run?.messageId ?? mintAgentSessionOperationId(Date.now())
  assertBotRunWanted(run)
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host: turnHost,
    sessionId,
    callerKey: `bot-chat:${botId}`,
    turn: {
      body,
      ...(from ? {} : { personsMessage: true }),
      operationId,
      expectedRuntimeFence: host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence,
      delivery: 'queue',
      ...(targetSelection ? { targetSelection } : {}),
      // Asked again once a mutation queued ahead of it lets the send run.
      ...(run?.beforeDelivery ? { beforeRun: () => assertBotRunWanted(run) } : {}),
      ...botRunAdmission(run, () => assertBotRunWanted(run), sessionId, operationId, body)
    }
  })
  return { sessionId, outcome, fingerprint: agentSessionSendBodyFingerprint(sessionId, body) }
}

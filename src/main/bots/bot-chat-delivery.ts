import type { AutomationTriggeredBy } from '../../shared/bots/bot-acts-for'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import type { StructuredAgentSessionFirstMessage } from '../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { agentSessionSendBodyFingerprint } from '../../shared/agent-session/requests/structured-agent-session-send-mutation'
import {
  sendAgentTurn,
  type StructuredAgentTurnHost,
  type StructuredSessionTurnOutcome
} from '../runtime/orchestration/turn-delivery/send-agent-turn'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import type { TookOverNotice } from '../../shared/native-chat/took-over-notice'
import type { AutomationRunMessage } from '../../shared/automations/automation-run-message'
import type { BotChatHost } from './bot-chat-session'

/** What Orca writes on an automation run's message: where what the bot learns came from, who did
 *  the event, and the run itself for the chat's row. */
export type BotRunFields = {
  memorySource?: string
  triggeredBy?: AutomationTriggeredBy
  automationRun?: AutomationRunMessage
  images?: readonly { path: string }[]
  /** The prompt's message id; an automation run's is derived from the run so a restart finds its turn. */
  messageId?: string
}

/** A message to a bot's session, as native chat sends it. */
export function botMessageBody(
  text: string,
  { memorySource, triggeredBy, automationRun, images = [] }: BotRunFields = {}
): StructuredAgentSessionFirstMessage['body'] {
  const imageBlocks = images.map(({ path }) => ({ type: 'image-ref' as const, path }))
  return {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text }, ...imageBlocks],
    ...(memorySource ? { memorySource } : {}),
    ...(memorySource && triggeredBy ? { triggeredBy } : {}),
    ...(automationRun ? { origin: 'automation-run' as const, automationRun } : {})
  }
}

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
  run?: BotRunFields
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
  const outcome = await sendAgentTurn({
    kind: 'structured-session',
    host: turnHost,
    sessionId,
    callerKey: `bot-chat:${botId}`,
    turn: {
      body,
      ...(from ? {} : { personsMessage: true }),
      operationId: run?.messageId ?? mintAgentSessionOperationId(Date.now()),
      expectedRuntimeFence: host.deps.store.requireWritableRecord(sessionId).lease.runtimeFence,
      delivery: 'queue'
    }
  })
  return { sessionId, outcome, fingerprint: agentSessionSendBodyFingerprint(sessionId, body) }
}

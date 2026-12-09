// What a new chat in a bot's Home starts with.
import { randomUUID } from 'node:crypto'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type {
  BotChatCreationOrigin,
  BotConversationActsFor
} from '../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import type { InProcessCreateOptions } from '../native-chat/agent-session-wire/acquisition/structured-agent-session-create-options'
import type { BotRunFields } from './bot-run-message-body'

export type BotSessionStart = {
  creationOrigin?: BotChatCreationOrigin
  sessionId?: string
  message?: { text: string; clientMessageId: string; run?: BotRunFields }
  /** Background work that cancels instead of installing the host once it is shutting down. */
  refuseDuringShutdown?: true
} & (
  | {
      background: true
      /** Whom the conversation acts for, recorded before it starts; unrecorded, its first message says. */
      actsFor?: BotConversationActsFor
    }
  // A chat with a tab names whom it acts for before it starts, which names whose tab it is.
  | { background?: undefined; actsFor: BotConversationActsFor }
) &
  InProcessCreateOptions

export function allocateBotSessionId(runtime: OrcaRuntimeService, input: BotSessionStart): string {
  const sessionId = input.sessionId ?? randomUUID()
  if (input.actsFor) {
    // A caller-supplied id can resume a session founded before origin was recorded.
    const origin = input.sessionId === undefined ? input.creationOrigin : undefined
    runtime.getOrchestrationDb().recordBotConversationActsFor(sessionId, input.actsFor, origin)
  }
  return sessionId
}

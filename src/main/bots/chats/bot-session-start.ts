// What a new chat in a bot's Home starts with.
import type { BotConversationActsFor } from '../../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import type { InProcessCreateOptions } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-create-options'
import type { BotRunFields } from '../runs/bot-run-message-body'

export type BotSessionStart = {
  sessionId?: string
  /** Keep the new empty chat out of ordinary empty-chat reuse until its first message lands. */
  alwaysNew?: boolean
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
  | { background?: undefined; actsFor: BotConversationActsFor; tabGroupId?: string }
) &
  InProcessCreateOptions

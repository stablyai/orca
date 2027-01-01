// What a new chat in a bot's Home starts with.
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { Bot } from '#shared/bot-types'
import type { BotConversationActsFor } from '../../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import type { InProcessCreateOptions } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-create-options'
import type { BotRunFields } from '../runs/bot-run-message-body'

export type BotSessionStart = {
  sessionId?: string
  message?: { text: string; clientMessageId: string; run?: BotRunFields }
  /** Background work that cancels instead of installing the host once it is shutting down. */
  refuseDuringShutdown?: true
  /** Explicit per-automation permission mode when configured (always bounded by the bot's setting). */
  explicitPermissionMode?: AgentChatPermissionChoice
  /** Original bot agent when a cross-agent `agentSetup` overrides `bot.agent` for an automation run. */
  ceilingAgent?: Bot['agent']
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

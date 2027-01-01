// What a new chat in a bot's Home starts with.
import type { AgentChatPermissionChoice } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import type { BotConversationActsFor } from '../../runtime/orchestration/db/bot-requests/bot-conversation-acts-for-store'
import type { InProcessCreateOptions } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-create-options'
import type { BotRunFields } from '../runs/bot-run-message-body'

export type BotSessionStart = {
  sessionId?: string
  message?: { text: string; clientMessageId: string; run?: BotRunFields }
  /** Background work that cancels instead of installing the host once it is shutting down. */
  refuseDuringShutdown?: true
  /** True when the run consumes untrusted external input (webhooks, mail, calendar, app events). */
  externalInput?: boolean
  /** Explicit per-automation permission mode override when configured. */
  explicitPermissionMode?: AgentChatPermissionChoice
  /** True only when the owner explicitly authorized the automation's permission override. */
  explicitPermissionModeOwnerAuthorized?: boolean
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

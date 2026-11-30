// What a bot's chat sessions need from their host: the types the keepers and the promotion share.
import type { Bot } from '../../shared/bot-types'
import type { BotController } from './bot-controller'
import type { BotHomeHost } from './bot-home-chat-name'
import type { QueuedCarryHost } from './bot-chat-queued-carry'
import type { StructuredAgentTurnHost } from '../runtime/orchestration/turn-delivery/send-agent-turn'
import type { StructuredAgentSessionCloseOutcome } from '../runtime/agent-session/lifecycle/structured-agent-session-close'
import type { AgentMessageSource } from '../../shared/agent-session/journal/agent-session-message-source'
import type { AutomationTriggeredBy } from '../../shared/bots/bot-acts-for'
import type { AutomationRunMessage } from '../../shared/automations/automation-run-message'
import type { TookOverNotice } from '../../shared/native-chat/took-over-notice'

export type BotChatHost = StructuredAgentTurnHost & BotHomeHost & QueuedCarryHost

export type BotChatDependencies = {
  bots: Pick<BotController, 'list' | 'setChatSession'>
  /** Installs the native-chat host on first use. */
  host: () => Promise<BotChatHost>
  /** Creates `sessionId` at rest, with its tab, in the bot's home; its first message starts it. */
  createChat: (bot: Bot, sessionId: string) => Promise<void>
  /** Shows the Chat's tab again if it was closed. */
  showTab: (bot: Bot, sessionId: string) => Promise<void>
  /** Stops the Chat and removes its tab; its history stays. A close that cannot be proven keeps the tab. */
  closeChat: (
    sessionId: string
  ) => Promise<Pick<StructuredAgentSessionCloseOutcome, 'stopped' | 'reason'>>
  /** Ends the mail a replaced Chat never read; its senders hear why it went unread. */
  dropUnreadMail: (
    bot: Bot,
    replacedSessionId: string | null,
    why?: 'new-chat' | 'moved-home'
  ) => Promise<void>
}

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

/** Who a bot chat's message is from: absent, a person; else another agent, or one of Orca's own turns. */
export type BotChatSender =
  | AgentMessageSource
  | 'bot-created'
  | 'card-answer'
  | { kind: 'took-over'; tookOver: TookOverNotice }

// Public types for the Feishu/Lark router.
import type { PendingPromptOption } from '../../shared/agent-status/contracts/agent-pending-prompt'
import type { LarkCardText } from './lark-card-words'
import type { LarkChatModeClient, LarkNormalGroupCheck } from './lark-chat-mode'
import type { Bot } from '../../shared/bot-types'
import type { AdmissionNoticeKind } from '../local-connectors/admission'
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkUnaskedMessage } from './lark-message-triggers'
import type { LarkStateStore } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

export type LarkBufferedLine = { userId: string; name?: string; text: string }

export type LarkRoutedMessage = {
  app: LarkAppCredential
  bot: Bot
  event: LarkInboundMessageEvent
  text: string
  role: 'owner' | 'member'
  senderName?: string
  /** Our own assistant that wrote it on the sender's behalf. */
  via?: { userId: string; name: string }
  isGroup: boolean
  mentionedBot?: boolean
  /** Follows up in the group's stream by quoting the assistant, which addresses it as a mention does. */
  quotedBot?: boolean
  existingThreadId?: string
  existingRootMessageId?: string
  teammateContext: LarkBufferedLine[]
  /** Told once the message waits in its conversation's queue. */
  onQueued?: () => void
  /** Woken by an owner-configured per-group main-chat regex rule (never a real @mention). */
  regexTriggered?: boolean
}

export type LarkPendingPrompt = {
  appId: string
  externalId: string
  promptId: string
  kind: 'approval' | 'question'
  title: string | LarkCardText
  /** Kept on the card once words typed here answer it: "1, 3" means nothing without the list. */
  asked?: string
  openMessageId: string
  /** Lark's own time for the card, in ms. */
  sentAt?: string
  chatId?: string
  isGroup?: boolean
  /** Its answer reaches the chat as a message. */
  answeredByMessage?: true
  options?: readonly PendingPromptOption[]
}

export type LarkRouterDeps = {
  stateStore: LarkStateStore
  getApp: (appId: string) => LarkAppCredential | null
  getBot: (botId: string) => Bot | null
  /** A bot's message as the person our own assistant wrote it for, if it did. */
  asAsker?: (event: LarkInboundMessageEvent) => Promise<LarkInboundMessageEvent>
  quotesAssistant?: (
    app: LarkAppCredential,
    event: LarkInboundMessageEvent
  ) => Promise<boolean | undefined>
  /** Whether an event that came late is for a message recalled since. */
  isMessageGone?: (event: LarkInboundMessageEvent) => Promise<boolean>
  /** Asked before a message takes anything along: whether it answered a question. */
  answeredByTyping?: (routed: LarkRoutedMessage) => Promise<boolean>
  /** REST client accessor for live normal-group chat-mode verification on regex matches. */
  getClient?: (appId: string) => LarkChatModeClient | null
  /** Confirms a group chat is a normal group (not a topic group) before firing a regex trigger. */
  isNormalGroup?: (appId: string, chatId: string) => Promise<boolean | LarkNormalGroupCheck>
  /** Bounded backoff delays (ms) for transient chat-mode lookup failures; defaults to [500, 1500]. */
  chatModeRetryDelaysMs?: readonly number[]
  onAuthorizedMessage: (routed: LarkRoutedMessage) => Promise<void>
  /** A person's group message that asked the bot nothing; automations may start on it. */
  onUnaskedMessage?: (heard: LarkUnaskedMessage) => Promise<void>
  /** Whether a chat on this host answers the conversation. */
  hasChat?: (externalId: string) => boolean
  sendNotice: (
    app: LarkAppCredential,
    event: LarkInboundMessageEvent,
    text: string,
    kind: AdmissionNoticeKind
  ) => Promise<boolean | void>
  sendNote?: (app: LarkAppCredential, event: LarkInboundMessageEvent, text: string) => Promise<void>
  onOwnerPaired?: (app: LarkAppCredential, ownerOpenId: string, chatId: string) => Promise<void>
  onPromptAnswer?: (
    prompt: LarkPendingPrompt,
    optionId: string,
    actorOpenId: string,
    meta?: { role?: 'owner' | 'member'; bindingId?: string }
  ) => Promise<boolean>
  onStalePromptTap?: (
    appId: string,
    externalId: string,
    promptId: string
  ) => Promise<{ header?: string; text: string } | null>
  onStopRequested?: (
    appId: string,
    externalId: string,
    openMessageId?: string,
    turnId?: number,
    /** Stops only while this request is open. */
    request?: string
  ) => Promise<boolean>
  now?: () => number
}

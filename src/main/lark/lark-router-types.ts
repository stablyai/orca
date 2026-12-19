// Public types for the Feishu/Lark router.
import type { Bot } from '../../shared/bot-types'
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkStateStore } from './lark-state-store'
import type { LarkInboundMessageEvent } from './lark-ws-events'

export type LarkBufferedLine = { userId: string; name?: string; text: string }

export type LarkAuthorizedDispatch = {
  role: 'owner' | 'member'
  isGroup: boolean
  mentionedBot: boolean
  thread: { threadId: string; rootMessageId: string } | null
  senderName?: string
  teammateContext: LarkBufferedLine[]
  restoreTeammateContext: () => void
}

export type LarkRoutedMessage = {
  app: LarkAppCredential
  bot: Bot
  event: LarkInboundMessageEvent
  text: string
  role: 'owner' | 'member'
  senderName?: string
  isGroup: boolean
  mentionedBot?: boolean
  existingThreadId?: string
  existingRootMessageId?: string
  teammateContext: LarkBufferedLine[]
}

export type LarkPendingPrompt = {
  appId: string
  externalId: string
  promptId: string
  kind: 'approval' | 'question'
  title: string
  openMessageId: string
  options?: readonly { id: string; label: string }[]
}

export type LarkRouterDeps = {
  stateStore: LarkStateStore
  getApp: (appId: string) => LarkAppCredential | null
  getBot: (botId: string) => Bot | null
  onAuthorizedMessage: (routed: LarkRoutedMessage) => Promise<void>
  sendNotice: (
    app: LarkAppCredential,
    event: LarkInboundMessageEvent,
    text: string
  ) => Promise<boolean | void>
  sendNote?: (
    app: LarkAppCredential,
    event: LarkInboundMessageEvent,
    text: string
  ) => Promise<boolean | void>
  onOwnerPaired?: (app: LarkAppCredential, ownerOpenId: string, chatId: string) => Promise<void>
  onPromptAnswer?: (
    prompt: LarkPendingPrompt,
    optionId: string,
    actorOpenId: string
  ) => Promise<boolean>
  onStopRequested?: (
    appId: string,
    externalId: string,
    openMessageId?: string,
    turnId?: number
  ) => Promise<boolean>
  maxConsecutiveBotHops?: number
  now?: () => number
}

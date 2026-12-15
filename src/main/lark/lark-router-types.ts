// Public types for the Feishu/Lark router.
import type { Bot } from '../../shared/bot-types'
import type { LarkAppCredential } from './lark-credential-store'
import type { LarkRestClient } from './lark-rest-client'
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
  messageRef?: string
  recheckQuotes?: () => { text: string; messageRef?: string } | null
  isGroup: boolean
  existingThreadId?: string
  existingRootMessageId?: string
  teammateContext: LarkBufferedLine[]
  signal?: AbortSignal
}

export type LarkPendingPrompt = {
  appId: string
  externalId: string
  promptId: string
  kind: 'approval' | 'question'
  title: string
  openMessageId: string
  ownerOnly: boolean
  options?: readonly { id: string; label: string }[]
}

export type LarkRouterDeps = {
  stateStore: LarkStateStore
  ensureChat?: () => Promise<unknown> | undefined
  getClient: (appId: string) => LarkRestClient | null
  getApp: (appId: string) => LarkAppCredential | null
  getBot: (botId: string) => Bot | null
  onAuthorizedMessage: (routed: LarkRoutedMessage) => Promise<void | 'refused'>
  sendNotice: (
    app: LarkAppCredential,
    event: LarkInboundMessageEvent,
    text: string,
    kind?: 'unauthorized' | 'unsupported'
  ) => Promise<void>
  onOwnerPaired?: (app: LarkAppCredential, ownerOpenId: string, chatId: string) => Promise<void>
  onPromptAnswer?: (
    prompt: LarkPendingPrompt,
    optionId: string,
    actorOpenId: string
  ) => Promise<boolean>
  onStopRequested?: (appId: string, externalId: string) => Promise<boolean>
  now?: () => number
}

import { randomUUID } from 'node:crypto'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import { parsePluginConversation } from '#shared/connectors/plugin-chat-accounts'
import { isLocalDirectDeliveryId } from '../../external-conversations/local-connector-replies'
import type { ChatButton, ChatMessageAt } from '#shared/plugins/workers/plugin-chat-protocol'
import type { BotOwnerNoticeCode } from '../../bots/core/bot-owner-notice-copy'
import type { ChatAppPlan, ChatAppStateStore } from './chat-app-state-store'

/** An answer that waits in the shared outbox. */
export type Row = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }

export const answerKey = (externalId: string, answerDeliveryId: string): string =>
  `${externalId}\0${answerDeliveryId}`

export const newPost = (text: string): ChatAppPlan['posts'][number] => ({ id: randomUUID(), text })

/** The message that an answer is for; a report has none. */
export function questionOf({ fill }: Row): ChatMessageAt | undefined {
  const [chat = '', message] = fill.answerDeliveryId.split('/')
  return message && !isLocalDirectDeliveryId(fill.answerDeliveryId)
    ? { chat: decodeURIComponent(chat), message: decodeURIComponent(message) }
    : undefined
}

/** Where a conversation goes on now. `root`: the message its chain began with, if it is there. `opened`: by the app, for the answer under way. */
export function placeNow(state: ChatAppStateStore, externalId: string, opened?: string) {
  const { account, chat: first, kind, id } = parsePluginConversation(externalId)
  const isDirect = kind === 'direct'
  const home = isDirect ? first : state.homeOf(account, first)
  const chat = isDirect ? first : state.chatNow(account, home)
  const isChain = kind === 'reply'
  const thread = isChain ? state.threadOf(account, home, externalId) : (id ?? opened)
  return { chat, home, kind, isChain, thread, root: isChain && chat === first ? id : undefined }
}

export type ChatAppOwnerNotice = {
  botId: string
  /** Of several notices about the same within seconds, only the first is shown. */
  about: string
  code: Extract<BotOwnerNoticeCode, `answer${string}` | 'chatClosed'>
  appName: string
  /** What the plugin said, or the post that may be missing. */
  detail?: string
  sessionId?: string
}

export type ChatAppSayOptions = {
  replyTo?: ChatMessageAt
  joins?: true
  /** The chat with the question; the owner hears if it may not have arrived. */
  asksIn?: string
  buttons?: ChatButton[]
  /** Right before each post goes; false keeps it. */
  before?: () => Promise<boolean>
  /** Waits when the app has no time; true sends the same post once more. */
  again?: (afterMs?: number) => Promise<boolean>
}

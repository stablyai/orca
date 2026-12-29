import { randomUUID } from 'node:crypto'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import { parsePluginConversation } from '#shared/connectors/plugin-chat-accounts'
import { isLocalDirectDeliveryId } from '../../external-conversations/local-connector-replies'
import type { ChatButton } from '#shared/plugins/workers/plugin-chat-protocol'
import type { BotOwnerNoticeCode } from '../../bots/core/bot-owner-notice-copy'
import type { ChatAppPlan, ChatAppStateStore } from './chat-app-state-store'

/** An answer that waits in the shared outbox. */
export type Row = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }

export const answerKey = (externalId: string, answerDeliveryId: string): string =>
  `${externalId}\0${answerDeliveryId}`

export const newPost = (text: string): ChatAppPlan['posts'][number] => ({ id: randomUUID(), text })

/** The message that an answer is for; a report has none, and one of before the chat got its new id
 *  is not there any more. */
export function questionOf({ fill }: Row, chatNow: string): string | undefined {
  const [chat = '', message] = fill.answerDeliveryId.split('/')
  return message &&
    decodeURIComponent(chat) === chatNow &&
    !isLocalDirectDeliveryId(fill.answerDeliveryId)
    ? decodeURIComponent(message)
    : undefined
}

/** Where a conversation goes on now. `root`: the message its chain began with. Neither that nor a
 *  thread comes along when the chat gets a new id. `opened`: by the app, for the answer under way. */
export function placeNow(state: ChatAppStateStore, externalId: string, opened?: string) {
  const { account, chat: first, kind, id } = parsePluginConversation(externalId)
  const chat = state.chatNow(account, first)
  const isChain = kind === 'reply'
  const isSame = chat === first
  const thread = isChain
    ? state.threadOf(account, chat, externalId)
    : isSame
      ? (id ?? opened)
      : undefined
  return { chat, kind, isChain, thread, root: isChain && isSame ? id : undefined }
}

export type ChatAppOwnerNotice = {
  botId: string
  /** Of several notices about the same within seconds, only the first is shown. */
  about: string
  code: Extract<BotOwnerNoticeCode, `answer${string}`>
  appName: string
  /** What the plugin said, or the post that may be missing. */
  detail?: string
  sessionId: string
}

export type ChatAppSayOptions = {
  replyTo?: string
  joins?: true
  /** The chat with the question; the owner hears if it may not have arrived. */
  asksIn?: string
  buttons?: ChatButton[]
}

import { randomUUID } from 'node:crypto'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import { isLocalDirectDeliveryId } from '../../external-conversations/local-connector-replies'
import type { ChatButton } from '#shared/plugins/workers/plugin-chat-protocol'
import type { BotOwnerNoticeCode } from '../../bots/core/bot-owner-notice-copy'
import type { ChatAppPlan } from './chat-app-state-store'

/** An answer that waits in the shared outbox. */
export type Row = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }

export const answerKey = (externalId: string, answerDeliveryId: string): string =>
  `${externalId}\0${answerDeliveryId}`

export const newPost = (text: string): ChatAppPlan['posts'][number] => ({ id: randomUUID(), text })

export const stopButton = (id: string): ChatButton => ({ id, label: 'Stop', style: 'bad' })

/** The message that an answer is for; a report has none. */
export function questionOf({ fill }: Row): string | undefined {
  const [, message] = fill.answerDeliveryId.split('/')
  return message && !isLocalDirectDeliveryId(fill.answerDeliveryId)
    ? decodeURIComponent(message)
    : undefined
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
  /** With everything in it, for somebody who decides on it. */
  asWritten?: boolean
  buttons?: ChatButton[]
}

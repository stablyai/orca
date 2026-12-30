import { randomUUID } from 'node:crypto'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import { isLocalDirectDeliveryId } from '../../external-conversations/local-connector-replies'
import type { ChatAppPlan } from './chat-app-state-store'

/** An answer that waits in the shared outbox. */
export type Row = JournalConnectorReplyRow & { fill: NonNullable<JournalConnectorReplyRow['fill']> }

export const answerKey = (externalId: string, answerDeliveryId: string): string =>
  `${externalId}\0${answerDeliveryId}`

export const newPost = (text: string): ChatAppPlan['posts'][number] => ({ id: randomUUID(), text })

/** The message that an answer is for; a report has none. */
export function questionOf({ fill }: Row): string | undefined {
  const [, message] = fill.answerDeliveryId.split('/')
  return message && !isLocalDirectDeliveryId(fill.answerDeliveryId)
    ? decodeURIComponent(message)
    : undefined
}

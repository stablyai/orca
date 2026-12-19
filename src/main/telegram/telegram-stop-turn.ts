import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type {
  ConversationKey,
  Delivery
} from '../external-conversations/external-conversation-types'

export type TelegramStopResultHandler = (
  externalId: string,
  token: string,
  res: Delivery,
  stopTurnId?: number
) => Promise<void> | void

/** Inline Stop keeps its legacy conversation-wide authority; native draft Stop stays turn-scoped. */
export function cancelTelegramStop(
  seam: ExternalConversationSeam,
  host: () => ExternalConversationHost,
  key: ConversationKey,
  receiptId: string,
  turnId?: number
): Promise<Delivery> {
  return typeof seam.queued === 'function'
    ? seam.cancel(host(), key, receiptId, turnId, undefined, true)
    : seam.cancel(host(), key, receiptId, turnId)
}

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

/** Inline Stop carries the host turn when the chat publishes one, keeping late taps turn-scoped. */
export function cancelTelegramStop(
  seam: ExternalConversationSeam,
  host: () => ExternalConversationHost,
  key: ConversationKey,
  receiptId: string,
  turnId?: number
): Promise<Delivery> {
  const linked = seam.linkedChat?.(key)
  const hostTurnId = linked?.sessionId
    ? host().chat?.current()?.publishedWork?.(linked.sessionId)?.activeTurn?.turnId
    : undefined
  return hostTurnId !== undefined
    ? seam.cancel(host(), key, receiptId, turnId, hostTurnId)
    : seam.cancel(host(), key, receiptId, turnId)
}

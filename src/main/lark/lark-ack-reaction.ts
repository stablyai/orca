// Adds the Lark pickup reaction and falls back to a plain-text reply when it fails.
import type { ConnectorAckReactions } from '../external-conversations/connector-ack-reactions'
import { replyLarkText } from './lark-bridge-delivery'
import { isLarkQuotaExceededError, LarkApiError } from './lark-http-transport'
import type { LarkRestClient } from './lark-rest-client'

const ACK_REACTION_EMOJI = 'OnIt'
const ACK_FALLBACK_TEXT = 'On it.'

export function trackLarkPickupAck(
  ackReactions: ConnectorAckReactions<string>,
  client: LarkRestClient,
  appId: string,
  messageId: string
): void {
  const ack = client
    .addReaction(messageId, ACK_REACTION_EMOJI)
    .then((r) => r.reactionId || null)
    .catch((error: unknown) => {
      console.warn('[lark-bridge] pickup reaction failed', {
        appId,
        messageId,
        code: error instanceof LarkApiError ? error.code : null,
        httpStatus: error instanceof LarkApiError ? error.httpStatus : null
      })
      if (ackReactions.has(appId, messageId) && !isLarkQuotaExceededError(error)) {
        void replyLarkText(client, messageId, ACK_FALLBACK_TEXT)
      }
      return null
    })
  ackReactions.track(appId, messageId, ack)
}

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
  const controller = new AbortController()
  const ack = client
    .addReaction(messageId, ACK_REACTION_EMOJI)
    .then((r) => r.reactionId || null)
    .catch(async (error: unknown) => {
      console.warn('[lark-bridge] pickup reaction failed', {
        appId,
        messageId,
        code: error instanceof LarkApiError ? error.code : null,
        httpStatus: error instanceof LarkApiError ? error.httpStatus : null
      })
      if (!controller.signal.aborted && !isLarkQuotaExceededError(error)) {
        await replyLarkText(client, messageId, ACK_FALLBACK_TEXT, {
          maxRateLimitRetries: 0,
          signal: controller.signal
        })
      }
      return null
    })
  ackReactions.track(appId, messageId, ack, undefined, () => controller.abort())
}

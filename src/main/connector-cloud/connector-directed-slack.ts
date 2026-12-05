import { slackPlaceOf } from '../../shared/connectors/slack-mirror-state'
import type { ConnectorMessage } from '../external-conversations/external-conversation-types'
import type { RequestDelivery, SendDelivery, ThreadDelivery } from './connector-deliveries'

function directedSlackRequest(delivery: RequestDelivery) {
  const { asker, conversation, deliveryId } = delivery
  if (
    conversation.source !== 'slack' ||
    !asker ||
    asker.app ||
    asker.via ||
    (delivery.kind === 'send' && delivery.resume)
  ) {
    return []
  }
  const place = slackPlaceOf(conversation.externalId)
  if (!place || place.channelId !== asker.place.id) {
    return []
  }
  const directed = place.channelId.startsWith('D')
    ? asker.place.kind === 'direct_message'
    : (asker.place.kind === 'channel' ||
        asker.place.kind === 'public_channel' ||
        asker.place.kind === 'private_channel') &&
      (delivery.mentioned === true || delivery.bareMention === true)
  return directed
    ? [{ deliveryId, ...(asker.messageRef ? { messageRef: asker.messageRef } : {}) }]
    : []
}

export function connectorDeliveryReply(
  account: string | null,
  delivery: ThreadDelivery,
  later: readonly SendDelivery[]
): Pick<ConnectorMessage, 'reply'> {
  if (!account || (delivery.kind !== 'start' && delivery.kind !== 'send')) {
    return {}
  }
  const directedSlack = [delivery, ...later].flatMap(directedSlackRequest)
  return {
    reply: {
      account,
      ...(later.length ? { carried: later.map((next) => next.deliveryId) } : {}),
      ...(directedSlack.length ? { directedSlack } : {})
    }
  }
}

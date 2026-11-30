import { fetchAskerImages, type AskerImages, type ConnectorImage } from './connector-asker-images'
import { waitForPromiseWithSignal } from '../../shared/concurrency/abort-signal-reason'
import { reservedCarriedImages } from './connector-carried-images'
import { refusalOf, type ConversationChain } from './external-conversation-chain'
import type { PreparedConnectorCarry } from './external-conversation-chat-send'
import type { DeliveryReceipts } from './external-conversation-delivery-receipts'
import type { ExternalConversationHost } from './external-conversation-host'
import { carriedMessages, readReturnedSnapshot } from './external-conversation-returned-carry'
import {
  conversationId,
  refused,
  type ConnectorMessage,
  type ConversationKey,
  type Delivery
} from './external-conversation-types'

export type ImageDestination = Parameters<typeof fetchAskerImages>[1] & { sessionId?: string }
export type PreparedImages = { images: readonly ConnectorImage[]; carry?: PreparedConnectorCarry }

export function runConnectorRequest({
  host,
  chain,
  receipts,
  askerImages,
  key,
  deliveryId,
  method,
  payload,
  message,
  queued,
  destination,
  deliver
}: {
  host: ExternalConversationHost
  chain: ConversationChain
  receipts: DeliveryReceipts
  askerImages?: AskerImages
  key: ConversationKey
  deliveryId: string
  method: 'connector.start' | 'connector.send'
  payload: unknown
  message: ConnectorMessage
  queued?: () => void
  destination: () => ImageDestination | undefined
  deliver: (signal: AbortSignal, prepared?: PreparedImages) => Promise<Delivery>
}): Promise<Delivery> {
  const id = conversationId(key)
  const preparation = message.imagePreparation
  const carried = preparation
    ? (message.later ?? []).flatMap(({ deliveryId, text }) =>
        deliveryId ? [{ deliveryId, text }] : []
      )
    : []
  if (!preparation || !askerImages || receipts.known(key, deliveryId)) {
    return receipts.run(
      key,
      deliveryId,
      method,
      payload,
      () => {
        queued?.()
        return chain.enqueue(id, deliver)
      },
      carried
    )
  }

  const release = receipts.reservePreparation(carried.length + 1)
  if (!release) {
    return Promise.resolve(refused('delivery_backlog_full'))
  }
  // Hold the conversation's sequence while preparing, before recording a receipt or creating a chat.
  // The cloud can resend this delivery if the machine quits during its download.
  queued?.()
  return chain
    .enqueue(id, async (lane) => {
      const signal = AbortSignal.any([lane, preparation.signal])
      const remaining = Math.floor(preparation.msLeft())
      if (signal.aborted || remaining < 1) {
        return refused(signal.aborted ? refusalOf(signal) : 'delivery_expired')
      }
      const target = receipts.known(key, deliveryId) ? undefined : destination()
      const sessionId = target?.sessionId
      // The journal read has the delivery's lease. Only sizing and downloads share the media budget.
      const lease = AbortSignal.any([signal, AbortSignal.timeout(remaining)])
      let snapshot: Awaited<ReturnType<typeof readReturnedSnapshot>> | undefined
      try {
        const chat =
          target && host.chat ? await waitForPromiseWithSignal(host.chat.ensure(), lease) : null
        lease.throwIfAborted()
        if (sessionId && chat) {
          snapshot = await readReturnedSnapshot(chat, sessionId, lease)
        }
      } catch (error) {
        if (lease.aborted) {
          return refused(signal.aborted ? refusalOf(signal) : 'delivery_expired')
        }
        throw error
      }
      let carry: PreparedConnectorCarry | undefined
      const selectCarry = (count: number) =>
        snapshot
          ? carriedMessages(key, snapshot.cards, message.reply?.account, Date.now(), count)
          : undefined
      const images = target
        ? await fetchAskerImages(askerImages, target, key, message, signal, {
            preparation,
            earlierSpace: (direct, bounded) => {
              const messages = selectCarry(direct.length)
              const space = reservedCarriedImages(
                messages?.blocks ?? [],
                messages?.connectorImages ?? [],
                bounded
              )
              if (sessionId && snapshot && messages && !bounded.aborted) {
                carry = { sessionId, messages, space, isCurrent: snapshot.isCurrent }
              }
              return space
            }
          })
        : undefined
      if (signal.aborted || preparation.msLeft() <= 0) {
        return refused(signal.aborted ? refusalOf(signal) : 'delivery_expired')
      }
      if (sessionId && snapshot && !carry) {
        const messages = selectCarry(images?.filter((image) => !image.earlier).length ?? 0)
        if (messages) {
          carry = { sessionId, messages, isCurrent: snapshot.isCurrent }
        }
      }
      const prepared = images ? { images, carry } : undefined
      release()
      return receipts.run(
        key,
        deliveryId,
        method,
        payload,
        () => deliver(signal, prepared),
        carried
      )
    })
    .finally(release)
}

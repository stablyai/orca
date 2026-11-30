import { expect, it } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { connectorAskerImages } from './connector-asker-images'
import { runConnectorRequest } from './connector-image-preparation'
import { ConversationChain } from './external-conversation-chain'
import type { ConversationChat } from './external-conversation-chat'
import { DeliveryReceipts } from './external-conversation-delivery-receipts'
import { conversationId, type ConversationKey } from './external-conversation-types'

const drained = () => new Promise<void>((resolve) => setImmediate(resolve))

it.each([100, 1000])(
  'holds one cold chat open per conversation across repeated cancellation at %i owners',
  async (owners) => {
    const db = new OrchestrationDb(':memory:')
    const signal = new AbortController().signal
    const chain = new ConversationChain(signal)
    const opening = Promise.withResolvers<void>()
    const keys: ConversationKey[] = Array.from({ length: owners }, (_, index) => ({
      source: 'slack',
      externalId: `T1:C1:${index}.0:UBOT`
    }))
    const opened = new Map<string, number>()
    const chat = {
      conversation: async (id: string) => {
        opened.set(id, (opened.get(id) ?? 0) + 1)
        await opening.promise
        return {
          journal: { queuedMessages: { revision: () => 'current', returned: async () => [] } }
        }
      }
    } as unknown as ConversationChat
    const receipts = new DeliveryReceipts(() => db)
    const reader = connectorAskerImages({
      read: async () => null,
      store: async () => {
        throw new Error('there is no image to store')
      }
    })
    const start = (key: ConversationKey, deliveryId: string) =>
      runConnectorRequest({
        host: {
          chat: { current: () => chat, ensure: async () => chat, onChanged: () => () => {} }
        },
        chain,
        receipts,
        askerImages: reader,
        key,
        deliveryId,
        method: 'connector.send',
        payload: ['<@UBOT>'],
        message: {
          text: '<@UBOT>',
          imagePreparation: { read: async () => null, signal, msLeft: () => 10_000 }
        },
        destination: () => ({
          sessionId: key.externalId,
          agent: 'claude',
          bot: { botId: 'bot-1' }
        }),
        deliver: async () => ({ outcome: 'accepted' })
      })
    const first = keys.map((key) => start(key, 'first'))
    try {
      await drained()
      expect(opened.size).toBe(owners)
      for (const key of keys) {
        chain.cancel(conversationId(key), 'conversation_cancelled')
      }
      for (const round of ['second', 'third']) {
        const successors = await Promise.all(keys.map((key) => start(key, round)))
        expect(successors.filter((each) => each.outcome === 'refused')).toHaveLength(owners)
        expect([...opened.values()].every((count) => count === 1)).toBe(true)
      }
      opening.resolve()
      await Promise.all(first)
      await expect(start(keys[0]!, 'successor')).resolves.toEqual({ outcome: 'accepted' })
      expect(opened.get(keys[0]!.externalId)).toBe(2)
    } finally {
      opening.resolve()
      await Promise.allSettled(first)
      db.close()
    }
  }
)

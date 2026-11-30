import { expect, it } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { connectorAskerImages } from './connector-asker-images'
import { runConnectorRequest } from './connector-image-preparation'
import { ConversationChain } from './external-conversation-chain'
import type { ConversationChat } from './external-conversation-chat'
import {
  CONNECTOR_PENDING_RECEIPT_LIMIT,
  DeliveryReceipts
} from './external-conversation-delivery-receipts'
import { conversationId, type ConversationKey, type Delivery } from './external-conversation-types'

const drained = () => new Promise<void>((resolve) => setImmediate(resolve))

it.each([
  [100, 'cancelled'],
  [1000, 'cancelled'],
  [100, 'expired'],
  [1000, 'expired']
] as const)(
  'bounds stalled cold-chat preparation at %i owners when requests are %s',
  async (owners, end) => {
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
    const start = (key: ConversationKey, deliveryId: string, msLeft = () => 10_000) =>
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
          imagePreparation: { read: async () => null, signal, msLeft }
        },
        destination: () => ({
          sessionId: key.externalId,
          agent: 'claude',
          bot: { botId: 'bot-1' }
        }),
        deliver: async () => ({ outcome: 'accepted' })
      })
    const outcomes: Delivery[] = []
    const held: Promise<Delivery>[] = []
    let round = 0
    const enqueueRound = () => {
      const id = round
      for (const key of keys) {
        const result = start(key, String(id), () => (round === id ? 10_000 : 0))
        held.push(result)
        void result.then((outcome) => outcomes.push(outcome))
      }
    }
    enqueueRound()
    try {
      await drained()
      expect(opened.size).toBe(owners)
      if (end === 'cancelled') {
        for (const key of keys) {
          chain.cancel(conversationId(key), 'conversation_cancelled')
        }
        for (round = 1; round <= 2; round += 1) {
          enqueueRound()
          await drained()
          expect(outcomes).toHaveLength(round * owners)
        }
      } else {
        const full = CONNECTOR_PENDING_RECEIPT_LIMIT / owners
        for (round = 1; round <= full + 1; round += 1) {
          enqueueRound()
          await drained()
          expect(outcomes).toHaveLength(Math.max(round + 1 - full, 0) * owners)
        }
        expect(
          outcomes.every(
            (outcome) => outcome.outcome === 'refused' && outcome.reason === 'delivery_backlog_full'
          )
        ).toBe(true)
      }
      expect([...opened.values()].every((count) => count === 1)).toBe(true)
      opening.resolve()
      await Promise.all(held)
      await expect(start(keys[0]!, 'successor')).resolves.toEqual({ outcome: 'accepted' })
      expect(opened.get(keys[0]!.externalId)).toBe(2)
    } finally {
      opening.resolve()
      await Promise.allSettled(held)
      db.close()
    }
  }
)

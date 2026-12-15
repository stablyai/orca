import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BotItemsOwnerDelete } from '../../../../../shared/rpc-contract/bots-items-params'
import type { BotRef } from '@/lib/bot-hosts'

const callBotRpcMock = vi.hoisted(() => vi.fn())

vi.mock('@/lib/bot-hosts', () => ({
  botRefKey: (bot: BotRef) => `${bot.hostId}\0${bot.id}`,
  callBotRpc: (...args: unknown[]) => callBotRpcMock(...args)
}))

import { deleteBotItemsAcrossBots } from './bot-item-bulk-writes'

const BOT_A: BotRef = { id: 'bot-a', hostId: 'local' }
const BOT_B: BotRef = { id: 'bot-b', hostId: 'local' }

beforeEach(() => {
  callBotRpcMock.mockReset()
})

describe('deleteBotItemsAcrossBots', () => {
  it('chunks selections exceeding 200 items into sequential RPC batches valid under BotItemsOwnerDelete', async () => {
    const batchSizes: number[] = []
    callBotRpcMock.mockImplementation(
      async (_bot: BotRef, method: string, params: { botId: string; items: string[] }) => {
        expect(method).toBe('bots.items.owner.delete')
        // Every chunk must satisfy the real RPC contract schema (max 200 items).
        expect(BotItemsOwnerDelete.safeParse(params).success).toBe(true)
        batchSizes.push(params.items.length)
        return { deleted: params.items }
      }
    )

    const items = Array.from({ length: 250 }, (_, index) => ({ uid: `u-${index}` }))
    const result = await deleteBotItemsAcrossBots(items, BOT_A)

    expect(batchSizes).toEqual([200, 50])
    expect(result.failed).toBe(false)
    expect(result.firstError).toBeUndefined()
    expect(result.deleted.size).toBe(250)
  })

  it('reports deleted UIDs from succeeding bots and earlier chunks when another bot or later chunk fails', async () => {
    const failure = new Error('item_open')
    callBotRpcMock.mockImplementation(
      async (bot: BotRef, _method: string, params: { items: string[] }) => {
        if (bot.id === BOT_A.id) {
          throw failure
        }
        if (params.items.includes('b-200')) {
          throw new Error('second_chunk_failed')
        }
        return { deleted: params.items }
      }
    )

    const itemsA = [{ uid: 'a-1', bot: BOT_A }]
    const itemsB = Array.from({ length: 205 }, (_, index) => ({
      uid: `b-${index}`,
      bot: BOT_B
    }))
    const result = await deleteBotItemsAcrossBots([...itemsA, ...itemsB], (entry) => entry.bot)

    expect(result.firstError).toBe(failure)
    expect(result.deleted.has('a-1')).toBe(false)
    expect(result.deleted.has('b-0')).toBe(true)
    expect(result.deleted.has('b-199')).toBe(true)
    expect(result.deleted.has('b-200')).toBe(false)
    expect(result.deleted.size).toBe(200)
  })
})

import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  noteBotItemSeen,
  noteBotItemsSeen,
  noteBotItemsSeenMany,
  readBotItemSeen,
  readBotItemsSeen,
  readBotItemsSeenVersion,
  resetBotItemsSeenForTest,
  subscribeBotItemsSeen
} from './bot-items-seen'

const bot = { id: 'b1', hostId: 'local' as const }

afterEach(() => resetBotItemsSeenForTest())

describe('bot items seen marks', () => {
  it("reads the higher of the host's mark and this window's", () => {
    expect(readBotItemsSeen({ ...bot, itemsSeen: 5 })).toBe(5)
    noteBotItemsSeen(bot, 'e9')
    expect(readBotItemsSeen({ ...bot, itemsSeen: 5 })).toBe(9)
    expect(readBotItemsSeen({ ...bot, itemsSeen: 20 })).toBe(20)
  })

  it('tells readers only when a mark rises', () => {
    const listener = vi.fn()
    subscribeBotItemsSeen(listener)
    noteBotItemsSeen(bot, 'e9')
    noteBotItemsSeen(bot, 'e4')
    noteBotItemsSeen(bot, 'e9')
    noteBotItemsSeen(bot, 'bad')
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('tracks per-item seen marks without moving the bot mark for other items', () => {
    const listener = vi.fn()
    subscribeBotItemsSeen(listener)
    const beforeVersion = readBotItemsSeenVersion()
    noteBotItemSeen(bot, 'i1', 10)
    expect(readBotItemSeen(bot, 'i1')).toBe(10)
    expect(readBotItemSeen(bot, 'i2')).toBe(0)
    expect(readBotItemsSeen({ ...bot, itemsSeen: 5 })).toBe(5)
    expect(readBotItemsSeenVersion()).toBe(beforeVersion + 1)
    // Lower or equal marks change nothing; batching notifies once.
    noteBotItemSeen(bot, 'i1', 10)
    noteBotItemsSeenMany([
      { bot, uid: 'i1', eventId: 12 },
      { bot, uid: 'i2', eventId: 20 }
    ])
    expect(readBotItemSeen(bot, 'i1')).toBe(12)
    expect(readBotItemSeen(bot, 'i2')).toBe(20)
    expect(listener).toHaveBeenCalledTimes(2)
  })
})

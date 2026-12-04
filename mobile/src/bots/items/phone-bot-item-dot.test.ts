import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' }, AppState: {} }))

import { readHostBotsEntry } from '../host-bot-store'
import {
  registerHostBotsClient,
  removePairedHostBots,
  resetHostBotsLifetimeForTest
} from '../host-bots-lifetime'
import { hostBotsKey, readHostBots } from '../host-bots-read'
import { flushed, listReply, statusReply, wire } from '../test-support/host-bots-wire'
import { phoneBotItemDot } from './phone-bot-item-dot'
import { resetPhoneBotItemMarksForTest, sendPhoneBotItemMark } from './phone-bot-item-marks'

const KEY = hostBotsKey('mac-1')
const row = (uid: string, ol: number) => ({ uid, othersLastEventId: `e${ol}` })

async function listed(
  link: ReturnType<typeof wire>,
  bot: Record<string, unknown>,
  itemsWatermark = true
) {
  const read = readHostBots(link.client, KEY)
  link.status.at(-1)?.resolve(statusReply())
  await flushed()
  link.sent.at(-1)?.resolve(listReply('One', bot, { itemsWatermark }))
  expect((await read).kind).toBe('bots')
  return readHostBotsEntry(KEY)!.bots[0]
}

async function connected(bot: Record<string, unknown>, itemsWatermark = true) {
  const link = wire()
  registerHostBotsClient('mac-1', link.client)
  return { link, bot: await listed(link, bot, itemsWatermark) }
}

afterEach(() => {
  removePairedHostBots('mac-1')
  resetHostBotsLifetimeForTest()
  resetPhoneBotItemMarksForTest()
})

describe('phone Needs you row dot', () => {
  it('reads by the bot cursor and its marks: a read item, a covered one, an Unread, a cleared one', async () => {
    const { bot } = await connected({
      itemsSeen: 4,
      itemActivityMarks: { read: { seen: 7 }, again: { seen: 6, unread: 6 }, gone: { cleared: 9 } }
    })
    const dot = phoneBotItemDot(KEY, bot, 'e4')!
    expect(dot(row('new', 8))).toBe(true)
    expect(dot(row('read', 7))).toBe(false)
    expect(dot(row('covered', 3))).toBe(false)
    expect(dot(row('again', 6))).toBe(true)
    expect(dot(row('gone', 9))).toBe(false)
  })

  it("clears a row this phone reads at once, and follows the host's reply cursor before any list", async () => {
    const { link, bot } = await connected({ itemsSeen: 2, itemActivityMarks: {} })
    expect(phoneBotItemDot(KEY, bot, 'e2')!(row('a', 5))).toBe(true)

    const sending = sendPhoneBotItemMark(link.client, KEY, 'bot-1', 'a', { seen: 5 })
    // On its way: the row is read already.
    expect(phoneBotItemDot(KEY, bot, 'e2')!(row('a', 5))).toBe(false)
    await flushed()
    link.sent.at(-1)?.resolve({
      id: 'm',
      ok: true,
      result: { seenEventId: 'e6', marks: { a: { seen: 5 } } }
    })
    await sending
    const dot = phoneBotItemDot(KEY, bot, 'e2')!
    expect(dot(row('a', 5))).toBe(false)
    // The reply moved the cursor to e6: an item at e6 reads as read, one after it doesn't.
    expect(dot(row('b', 6))).toBe(false)
    expect(dot(row('c', 7))).toBe(true)
  })

  it('takes the item list read mark when it is newer than the bot list', async () => {
    const { bot } = await connected({ itemsSeen: 2, itemActivityMarks: {} })
    expect(phoneBotItemDot(KEY, bot, 'e5')!(row('a', 5))).toBe(false)
  })

  it('leaves a host that keeps marks but reads every item as its list opens to the mark its rows opened with', async () => {
    const { bot } = await connected({ itemsSeen: 2, itemActivityMarks: { a: { seen: 5 } } }, false)
    expect(phoneBotItemDot(KEY, bot, 'e2')).toBeNull()
  })

  it('leaves a host that keeps no per-item marks to the mark its rows opened with', async () => {
    const { bot } = await connected({ itemsSeen: 2 })
    expect(phoneBotItemDot(KEY, bot, 'e2')).toBeNull()
  })
})

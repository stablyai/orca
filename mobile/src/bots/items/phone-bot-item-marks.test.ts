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
import {
  phoneBotTakesItemMarks,
  readPhoneBotItemMarks,
  readPhoneBotItemsSeen,
  resetPhoneBotItemMarksForTest,
  sendPhoneBotItemMark
} from './phone-bot-item-marks'

const KEY = hostBotsKey('mac-1')

/** The intent client a sent mark carries, read without trusting its shape. */
function intentClientOf(params: unknown): unknown {
  if (!params || typeof params !== 'object' || !('intent' in params)) {
    return undefined
  }
  const { intent } = params
  return intent && typeof intent === 'object' && 'client' in intent ? intent.client : undefined
}

/** Reads the host's bots through `link` and publishes them; `bot` and `extra` shape the listing. */
async function list(
  link: ReturnType<typeof wire>,
  bot: Record<string, unknown>,
  extra: Record<string, unknown> = {}
): Promise<void> {
  const read = readHostBots(link.client, KEY)
  link.status.at(-1)?.resolve(statusReply())
  await flushed()
  link.sent.at(-1)?.resolve(listReply('One', bot, extra))
  expect((await read).kind).toBe('bots')
}

function listed() {
  const bot = readHostBotsEntry(KEY)?.bots[0]
  if (!bot) {
    throw new Error('no bot listed')
  }
  return bot
}

async function connected(extra: Record<string, unknown>) {
  const link = wire()
  registerHostBotsClient('mac-1', link.client)
  await list(link, { itemsSeen: 3, itemActivityMarks: { a: { seen: 4 }, b: { seen: 5 } } }, extra)
  return link
}

afterEach(() => {
  removePairedHostBots('mac-1')
  resetHostBotsLifetimeForTest()
  resetPhoneBotItemMarksForTest()
})

describe('phone item marks', () => {
  it('numbers a mark for the intent fence only on a host that keeps the watermark', async () => {
    const legacy = await connected({})
    const legacyMark = sendPhoneBotItemMark(legacy.client, KEY, 'bot-1', 'c', { seen: 7 })
    await flushed()
    expect(legacy.sent.at(-1)?.params).toEqual({ botId: 'bot-1', marks: { c: { seen: 7 } } })
    legacy.sent.at(-1)?.resolve({ id: 'm', ok: true, result: { marks: { c: { seen: 7 } } } })
    await legacyMark
    removePairedHostBots('mac-1')

    const fresh = await connected({ itemsWatermark: true })
    void sendPhoneBotItemMark(fresh.client, KEY, 'bot-1', 'c', { seen: 7 })
    void sendPhoneBotItemMark(fresh.client, KEY, 'bot-1', 'd', { seen: 8 })
    await flushed()
    const first = fresh.sent.at(-1)?.params
    expect(first).toEqual({
      botId: 'bot-1',
      marks: { c: { seen: 7 } },
      intent: { client: expect.any(String), seq: 2 }
    })
    // The next mark of the bot waits for the first to land, then goes with a higher seq.
    expect(fresh.sent).toHaveLength(2)
    fresh.sent.at(-1)?.resolve({ id: 'm', ok: true, result: { marks: {} } })
    await flushed()
    expect(fresh.sent.at(-1)?.params).toMatchObject({
      marks: { d: { seen: 8 } },
      intent: { client: intentClientOf(first), seq: 3 }
    })
  })

  it('a reply stands over the list, absent marks included, until a list sent after it lands', async () => {
    const link = await connected({ itemsWatermark: true })
    const sending = sendPhoneBotItemMark(link.client, KEY, 'bot-1', 'c', { seen: 7 })
    await flushed()
    // Shown at once, before the host answers.
    expect(readPhoneBotItemMarks(KEY, listed())?.c).toEqual({ seen: 7 })
    // The host's full map: `b` is gone there (its item closed), `c` read; its cursor moved.
    link.sent.at(-1)?.resolve({
      id: 'm',
      ok: true,
      result: { seenEventId: 'e6', marks: { a: { seen: 4 }, c: { seen: 7 } } }
    })
    await sending
    expect(readPhoneBotItemMarks(KEY, listed())).toEqual({ a: { seen: 4 }, c: { seen: 7 } })
    expect(readPhoneBotItemsSeen(KEY, listed())).toBe(6)

    // A list sent after the reply says everything: the reply retires, even where the list differs.
    await list(link, { itemsSeen: 5, itemActivityMarks: { b: { seen: 5 } } })
    expect(readPhoneBotItemMarks(KEY, listed())).toEqual({ b: { seen: 5 } })
    expect(readPhoneBotItemsSeen(KEY, listed())).toBe(5)
  })

  it('a list sent before the reply landed does not retire it', async () => {
    const link = await connected({ itemsWatermark: true })
    const sending = sendPhoneBotItemMark(link.client, KEY, 'bot-1', 'c', { seen: 7 })
    await flushed()
    const mark = link.sent.at(-1)
    const older = readHostBots(link.client, KEY)
    await flushed()
    mark?.resolve({ id: 'm', ok: true, result: { marks: { c: { seen: 7 } } } })
    await sending
    link.sent.at(-1)?.resolve(listReply('One', { itemActivityMarks: {} }))
    await older

    expect(readPhoneBotItemMarks(KEY, listed())).toEqual({ c: { seen: 7 } })
  })

  it('takes no reply once the host was removed while the mark was out', async () => {
    const link = await connected({ itemsWatermark: true })
    const sending = sendPhoneBotItemMark(link.client, KEY, 'bot-1', 'c', { seen: 7 })
    await flushed()
    const mark = link.sent.at(-1)
    removePairedHostBots('mac-1')
    registerHostBotsClient('mac-1', link.client)
    await list(link, { itemActivityMarks: { a: { seen: 4 } } })
    mark?.resolve({ id: 'm', ok: true, result: { marks: { c: { seen: 7 } } } })
    await sending

    expect(readPhoneBotItemMarks(KEY, listed())).toEqual({ a: { seen: 4 } })
  })

  it('a mark refused as item_changed is not sent again: the host is read, and its list decides', async () => {
    const link = await connected({ itemsWatermark: true })
    const refused = sendPhoneBotItemMark(link.client, KEY, 'bot-1', 'c', { seen: 7 })
    await flushed()
    const first = link.sent.at(-1)?.params
    const lists = () => link.sent.filter((request) => request.method === 'bots.list')
    const reads = lists().length
    link.sent.at(-1)?.resolve({
      id: 'm',
      ok: false,
      error: { code: 'item_changed', message: 'A newer change to these items came first.' }
    })
    await refused
    // Nothing of it stands over the list, and it isn't sent again.
    expect(readPhoneBotItemMarks(KEY, listed())).toEqual({ a: { seen: 4 }, b: { seen: 5 } })
    expect(link.sent.filter((request) => request.method === 'bots.items.owner.mark')).toHaveLength(
      1
    )

    // The host's bots are read again: it had taken the mark, so the row reads.
    await flushed()
    expect(lists()).toHaveLength(reads + 1)
    lists()
      .at(-1)
      ?.resolve(
        listReply(
          'One',
          { itemsSeen: 3, itemActivityMarks: { a: { seen: 4 }, c: { seen: 7 } } },
          {
            itemsWatermark: true
          }
        )
      )
    await flushed()
    expect(readPhoneBotItemMarks(KEY, listed())).toEqual({ a: { seen: 4 }, c: { seen: 7 } })

    // A later decision goes under a new number.
    void sendPhoneBotItemMark(link.client, KEY, 'bot-1', 'c', { seen: 7, unread: 7 })
    await flushed()
    expect(link.sent.at(-1)?.params).toEqual({
      botId: 'bot-1',
      marks: { c: { seen: 7, unread: 7 } },
      intent: { client: intentClientOf(first), seq: 2 }
    })
  })

  it('stops marks to a host that refuses the method, and drops only the one mark otherwise', async () => {
    const link = await connected({})
    const refused = sendPhoneBotItemMark(link.client, KEY, 'bot-1', 'c', { seen: 7 })
    await flushed()
    link.sent.at(-1)?.resolve({
      id: 'm',
      ok: false,
      error: { code: 'invalid_argument', message: 'no' }
    })
    await refused
    expect(phoneBotTakesItemMarks(KEY, listed())).toBe(true)
    expect(readPhoneBotItemMarks(KEY, listed())?.c).toBeUndefined()

    const unknown = sendPhoneBotItemMark(link.client, KEY, 'bot-1', 'c', { seen: 7 })
    await flushed()
    link.sent.at(-1)?.resolve({
      id: 'm',
      ok: false,
      error: { code: 'method_not_found', message: 'no' }
    })
    await unknown
    expect(phoneBotTakesItemMarks(KEY, listed())).toBe(false)
    const before = link.sent.length
    await sendPhoneBotItemMark(link.client, KEY, 'bot-1', 'c', { seen: 7 })
    expect(link.sent).toHaveLength(before)
  })
  it("a replaced connection drops the old one's marks on their way, and its sends wait behind none of them", async () => {
    const old = await connected({ itemsWatermark: true })
    void sendPhoneBotItemMark(old.client, KEY, 'bot-1', 'c', { seen: 7 })
    await flushed()
    const oldMark = old.sent.at(-1)
    expect(readPhoneBotItemMarks(KEY, listed())?.c).toEqual({ seen: 7 })

    const fresh = wire()
    registerHostBotsClient('mac-1', fresh.client)
    await list(
      fresh,
      { itemsSeen: 3, itemActivityMarks: { a: { seen: 4 } } },
      { itemsWatermark: true }
    )
    // Nothing of the old connection's send stands over the new list.
    expect(readPhoneBotItemMarks(KEY, listed())).toEqual({ a: { seen: 4 } })

    const next = sendPhoneBotItemMark(fresh.client, KEY, 'bot-1', 'd', { seen: 8 })
    await flushed()
    expect(fresh.sent.at(-1)?.params).toMatchObject({ marks: { d: { seen: 8 } } })
    fresh.sent.at(-1)?.resolve({
      id: 'm',
      ok: true,
      result: { marks: { a: { seen: 4 }, d: { seen: 8 } } }
    })
    await next
    // The old send landing late changes nothing here.
    oldMark?.resolve({ id: 'm', ok: true, result: { marks: { c: { seen: 7 } } } })
    await flushed()
    expect(readPhoneBotItemMarks(KEY, listed())).toEqual({ a: { seen: 4 }, d: { seen: 8 } })
  })

  it('a refusal through a replaced connection does not stop marks to the host', async () => {
    const old = await connected({ itemsWatermark: true })
    const sending = sendPhoneBotItemMark(old.client, KEY, 'bot-1', 'c', { seen: 7 })
    await flushed()
    const oldMark = old.sent.at(-1)
    const fresh = wire()
    registerHostBotsClient('mac-1', fresh.client)
    await list(
      fresh,
      { itemsSeen: 3, itemActivityMarks: { a: { seen: 4 } } },
      { itemsWatermark: true }
    )
    oldMark?.resolve({ id: 'm', ok: false, error: { code: 'method_not_found', message: 'no' } })
    await sending

    expect(phoneBotTakesItemMarks(KEY, listed())).toBe(true)
    void sendPhoneBotItemMark(fresh.client, KEY, 'bot-1', 'd', { seen: 8 })
    await flushed()
    expect(fresh.sent.at(-1)?.params).toMatchObject({ marks: { d: { seen: 8 } } })
  })

  it("a send through a replaced connection leaves the current one's pending mark of the item alone", async () => {
    const old = await connected({ itemsWatermark: true })
    const fresh = wire()
    registerHostBotsClient('mac-1', fresh.client)
    await list(
      fresh,
      { itemsSeen: 3, itemActivityMarks: { a: { seen: 4 } } },
      { itemsWatermark: true }
    )
    const current = sendPhoneBotItemMark(fresh.client, KEY, 'bot-1', 'c', { seen: 9 })
    await flushed()
    const sentBefore = old.sent.length
    // The old connection's send, made after: it would write the same item's pending mark, then delete it.
    void sendPhoneBotItemMark(old.client, KEY, 'bot-1', 'c', { seen: 7 })
    await flushed()
    expect(old.sent).toHaveLength(sentBefore)
    expect(readPhoneBotItemMarks(KEY, listed())?.c).toEqual({ seen: 9 })
    fresh.sent.at(-1)?.resolve({
      id: 'm',
      ok: true,
      result: { marks: { a: { seen: 4 }, c: { seen: 9 } } }
    })
    await current
    expect(readPhoneBotItemMarks(KEY, listed())?.c).toEqual({ seen: 9 })
  })

  it('item_changed reads the host with a list of its own, not one already on its way', async () => {
    const link = await connected({ itemsWatermark: true })
    const lists = () => link.sent.filter((request) => request.method === 'bots.list')
    // A list read already out when the mark is refused: sent before the refusal, it can't decide.
    void readHostBots(link.client, KEY)
    for (let round = 0; round < 2; round += 1) {
      link.status.forEach((request) => request.resolve(statusReply()))
      await flushed()
    }
    const out = lists().length
    const refused = sendPhoneBotItemMark(link.client, KEY, 'bot-1', 'c', { seen: 7 })
    await flushed()
    link.sent
      .findLast((request) => request.method === 'bots.items.owner.mark')
      ?.resolve({ id: 'm', ok: false, error: { code: 'item_changed', message: 'x' } })
    await refused
    for (let round = 0; round < 2; round += 1) {
      link.status.forEach((request) => request.resolve(statusReply()))
      await flushed()
    }
    expect(lists()).toHaveLength(out + 1)
  })
})

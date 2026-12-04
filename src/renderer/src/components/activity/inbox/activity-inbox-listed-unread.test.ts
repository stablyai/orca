// G4 at the owning layer: an Unread mark lights the rail's dot only while it is on a row the dot counts. A manual
// Unread kept on a snoozed or stale item turns the dot off once a current list shows no counted row holding one;
// until then the dot stays lit. Each reader answers for itself, and a failed read tries again at most three times.
import { afterEach, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { BotItemsNeedingYou } from './ActivityInboxBotRows'
import {
  areListedUnreadMarksLit,
  listedUnreadOf,
  publishListedUnread,
  readListedUnread,
  readListedUnreadRevision,
  releaseListedUnread,
  resetListedUnreadForTest
} from './activity-inbox-listed-unread'
import { createBoundedReadRetry } from './activity-inbox-read-retry'

afterEach(() => {
  resetListedUnreadForTest()
  vi.useRealTimers()
})

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the answer reads only the bot's ref.
const bot = { id: 'g4', hostId: 'local' } as Bot
const BOT = 'local\u0000g4'

function item(uid: string, at: number): BotItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the answer reads only these fields.
  return { uid, othersLastEventId: `e${at}` } as BotItem
}

/** `asleep` is Unread by hand and snoozed: in `open`, not among the counted rows. `awake` is counted. */
function lists(current: boolean, counted: BotItem[]): BotItemsNeedingYou {
  return {
    items: counted,
    open: [...counted, item('asleep', 7)],
    seen: 0,
    landed: true,
    current,
    source: null,
    openSetMarkSeq: null
  }
}

it('a snoozed manual Unread turns the dot off once a current list counts no Unread row; never before', () => {
  const marks = {
    'local\u0000g4\u0000asleep': { seen: 6, unread: 7 },
    'local\u0000g4\u0000awake': { seen: 9 }
  }
  // Mounted, with no list yet: not known, so lit.
  publishListedUnread('pruner', BOT, listedUnreadOf(undefined, bot, marks))
  expect(areListedUnreadMarksLit(BOT)).toBe(true)
  // A kept list, not current: still not known.
  publishListedUnread('pruner', BOT, listedUnreadOf(lists(false, [item('awake', 9)]), bot, marks))
  expect(areListedUnreadMarksLit(BOT)).toBe(true)
  // Current, and the only Unread is on the snoozed item: off.
  publishListedUnread('pruner', BOT, listedUnreadOf(lists(true, [item('awake', 9)]), bot, marks))
  expect(areListedUnreadMarksLit(BOT)).toBe(false)
  // It wakes and is counted again: lit.
  publishListedUnread(
    'pruner',
    BOT,
    listedUnreadOf(lists(true, [item('awake', 9), item('asleep', 7)]), bot, marks)
  )
  expect(areListedUnreadMarksLit(BOT)).toBe(true)
  // A newer event moved it past the Unread: that mark no longer says Unread.
  publishListedUnread('pruner', BOT, listedUnreadOf(lists(true, [item('asleep', 8)]), bot, marks))
  expect(areListedUnreadMarksLit(BOT)).toBe(false)
})

it("each reader's answer is its own: true over not known over false, and leaving takes back only its own", () => {
  expect(readListedUnread(BOT)).toBeUndefined()
  publishListedUnread('pruner', BOT, false)
  const settled = readListedUnreadRevision()
  publishListedUnread('inbox', BOT, undefined)
  expect(readListedUnread(BOT)).toBeUndefined()
  publishListedUnread('inbox', BOT, true)
  expect(readListedUnread(BOT)).toBe(true)
  // The same answer again moves nothing.
  const lit = readListedUnreadRevision()
  publishListedUnread('pruner', BOT, false)
  expect(readListedUnreadRevision()).toBe(lit)
  expect(lit).toBeGreaterThan(settled)

  releaseListedUnread('inbox', BOT)
  expect(readListedUnread(BOT)).toBe(false)
  // Another reader's leaving never takes the pruner's answer.
  releaseListedUnread('inbox', BOT)
  expect(readListedUnread(BOT)).toBe(false)
  releaseListedUnread('pruner', BOT)
  expect(readListedUnread(BOT)).toBeUndefined()
})

it('a failed read is tried again 5 s, 30 s and 120 s after each failure, then not until one lands', async () => {
  vi.useFakeTimers()
  const retry = vi.fn()
  const retries = createBoundedReadRetry(retry)
  const failAndWait = async (ms: number): Promise<void> => {
    retries.failed()
    await vi.advanceTimersByTimeAsync(ms - 1)
  }
  await failAndWait(5_000)
  expect(retry).toHaveBeenCalledTimes(0)
  await vi.advanceTimersByTimeAsync(1)
  expect(retry).toHaveBeenCalledTimes(1)
  await failAndWait(30_000)
  await vi.advanceTimersByTimeAsync(1)
  await failAndWait(120_000)
  await vi.advanceTimersByTimeAsync(1)
  expect(retry).toHaveBeenCalledTimes(3)
  // A fourth failure in a row waits for a notice or a reconnect.
  retries.failed()
  await vi.advanceTimersByTimeAsync(600_000)
  expect(retry).toHaveBeenCalledTimes(3)

  // A read that lands starts the count over.
  retries.landed()
  retries.failed()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(retry).toHaveBeenCalledTimes(4)
  retries.dispose()
})

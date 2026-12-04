import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type * as BotHosts from '@/lib/bot-hosts'
import type { Bot } from '../../../shared/bot-types'
import type { BotItemActivityMark } from '../../../shared/bots/bot-item-activity-marks'
import { publishBots, readBotHostEpoch } from './bot-catalog-snapshot'
import { sendBotHostLinkRead } from './bot-host-link-read'
import { startBotItemMarkHostSync } from './bot-item-mark-host-sync'
import {
  applyBotItemMarkEdits,
  readBotItemMarksForBot,
  resetBotItemMarksForBotForTest
} from './bot-item-marks-for-bot'

type BotHostsModule = typeof BotHosts

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-hosts', async (original) => ({
  ...(await original<BotHostsModule>()),
  callBotRpc: rpc
}))
// The read a landed send asks for is not under test here.
vi.mock('@/lib/bot-host-refresh', () => ({ beginBotHostUpdate: () => () => Promise.resolve() }))

let stop: (() => void) | null = null

afterEach(() => {
  stop?.()
  stop = null
  // A list read clears the host's watermark fact, which a later file sharing this worker would otherwise inherit.
  publishBots([], { threadReplies: false, webhooks: undefined })
  resetBotItemMarksForBotForTest()
  rpc.mockReset()
  vi.useRealTimers()
})

function botWith(id: string, itemActivityMarks: Record<string, BotItemActivityMark>): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  return { id, hostId: 'local', itemsSeen: 0, itemActivityMarks } as Bot
}

function startOnWatermarkHost(bots: Bot[]): void {
  vi.useFakeTimers()
  publishBots(bots, {
    threadReplies: false,
    webhooks: undefined,
    itemsWatermark: { value: true, epoch: readBotHostEpoch('local') ?? 0, runtimeId: undefined },
    readSent: sendBotHostLinkRead('local').sent
  })
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  stop = startBotItemMarkHostSync()
}

it('S5: five watermark bots with 500 host marks each read all 500, Unreads included, past the store cap', () => {
  const bots = ['s5-a', 's5-b', 's5-c', 's5-d', 's5-e'].map((id) => {
    const marks: Record<string, BotItemActivityMark> = {}
    for (let n = 1; n <= 500; n += 1) {
      marks[`u${n}`] = n % 100 === 0 ? { seen: n, unread: n + 1 } : { seen: n }
    }
    return botWith(id, marks)
  })
  startOnWatermarkHost(bots)

  // The store mirrors them for display and holds 2,000 of the 2,500.
  expect(Object.keys(useAppStore.getState().botItemActivityMarks)).toHaveLength(2000)
  for (const bot of bots) {
    const marks = readBotItemMarksForBot(bot)
    expect(Object.keys(marks)).toHaveLength(500)
    expect(Object.keys(marks).filter((uid) => marks[uid].unread !== undefined)).toEqual([
      'u100',
      'u200',
      'u300',
      'u400',
      'u500'
    ])
  }
})

it("this window's edits stand over the host's record: queued over on its way over its reply", async () => {
  const bot = botWith('order', { a: { seen: 1 }, b: { seen: 1 } })
  startOnWatermarkHost([bot])
  const reply = Promise.withResolvers<unknown>()
  rpc.mockReturnValueOnce(reply.promise)
  applyBotItemMarkEdits({ 'local\u0000order\u0000a': { seen: 3 } })
  await vi.advanceTimersByTimeAsync(100)
  // On its way.
  expect(rpc).toHaveBeenCalledTimes(1)
  expect(readBotItemMarksForBot(bot)).toEqual({ a: { seen: 3 }, b: { seen: 1 } })

  // Queued behind it: an Unread of the same item, and b's mark deleted.
  applyBotItemMarkEdits({
    'local\u0000order\u0000a': { seen: 3, unread: 4 },
    'local\u0000order\u0000b': null
  })
  expect(readBotItemMarksForBot(bot)).toEqual({ a: { seen: 3, unread: 4 } })

  // The reply to the first send says a is read and b still marked: the queued edits stay over it.
  rpc.mockResolvedValue({ marks: { a: { seen: 4 } } })
  reply.resolve({ marks: { a: { seen: 3 }, b: { seen: 1 } } })
  await vi.advanceTimersByTimeAsync(0)
  expect(readBotItemMarksForBot(bot)).toEqual({ a: { seen: 3, unread: 4 } })

  // Once they are answered too, the reply alone decides.
  await vi.advanceTimersByTimeAsync(100)
  expect(rpc).toHaveBeenCalledTimes(2)
  expect(readBotItemMarksForBot(bot)).toEqual({ a: { seen: 4 } })
})

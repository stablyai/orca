import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type * as BotHosts from '@/lib/bot-hosts'
import type { Bot } from '../../../shared/bot-types'
import type { BotItemActivityMark } from '../../../shared/bots/bot-item-activity-marks'
import {
  advanceBotItemIntentFence,
  isBotItemIntentStale,
  type BotItemIntent,
  type BotItemIntentFence
} from '../../../shared/bots/bot-item-read-state'
import { publishBots, readBotHostEpoch } from './bot-catalog-snapshot'
import { sendBotHostLinkRead } from './bot-host-link-read'
import {
  queueBotItemMarkPrunes,
  queueBotItemReadAll,
  startBotItemMarkHostSync,
  type BotItemReadAllControl
} from './bot-item-mark-host-sync'
import { readBotItemsSeen } from './bot-items-seen'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import {
  applyBotItemMarkEdits,
  readBotItemMarksForBot,
  subscribeBotItemMarkOverlay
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
  rpc.mockReset()
  vi.useRealTimers()
})

/** Lists `bots` from a host that keeps the read cursor below its oldest unread item, as a read sent `readSent`. */
function listFromWatermarkHost(bots: Bot[], readSent: number): void {
  publishBots(bots, {
    threadReplies: false,
    webhooks: undefined,
    itemsWatermark: { value: true, epoch: readBotHostEpoch('local') ?? 0, runtimeId: undefined },
    readSent
  })
}

function botWith(id: string, itemActivityMarks: Record<string, BotItemActivityMark>): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  return { id, hostId: 'local', itemsSeen: 3, itemActivityMarks } as Bot
}

function start(bot: Bot): void {
  vi.useFakeTimers()
  listFromWatermarkHost([bot], sendBotHostLinkRead('local').sent)
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  stop = startBotItemMarkHostSync()
}

const key = (botId: string, uid: string) => `local\u0000${botId}\u0000${uid}`
const sentParams = () => rpc.mock.calls.map((call) => call[2])

it('an Unread made just before Mark all read goes no further than the Mark all read', async () => {
  const bot = botWith('order-1', { a: { seen: 4 } })
  start(bot)
  const runs: BotItemReadAllControl[] = []
  applyBotItemMarkEdits({ [key('order-1', 'a')]: { seen: 4, unread: 4 } })
  await vi.advanceTimersByTimeAsync(50)
  queueBotItemReadAll(bot, 10, { run: async (control) => void runs.push(control) })
  await vi.advanceTimersByTimeAsync(200)

  // Only the Mark all read is on the wire: the older, unsent Unread is covered by it.
  expect(rpc).not.toHaveBeenCalled()
  expect(runs.map((control) => control.intent.seq)).toEqual([2])
})

it('an Unread made while Mark all read is out goes after it, numbered after it, and stops its resend', async () => {
  const bot = botWith('order-2', { a: { seen: 4 } })
  start(bot)
  rpc.mockResolvedValue({ marks: {} })
  const answered = Promise.withResolvers<void>()
  let control: BotItemReadAllControl | null = null
  queueBotItemReadAll(bot, 10, {
    run: async (given) => {
      control = given
      await answered.promise
    }
  })
  await vi.advanceTimersByTimeAsync(100)
  expect(control!.mayResend()).toBe(true)

  applyBotItemMarkEdits({ [key('order-2', 'a')]: { seen: 4, unread: 4 } })
  await vi.advanceTimersByTimeAsync(200)
  // Held behind the Mark all read; and a retry of it would now go over that Unread.
  expect(rpc).not.toHaveBeenCalled()
  expect(control!.mayResend()).toBe(false)

  answered.resolve()
  await vi.advanceTimersByTimeAsync(200)
  expect(sentParams()).toEqual([
    {
      botId: 'order-2',
      marks: { a: { seen: 4, unread: 4 } },
      intent: { client: control!.intent.client, seq: control!.intent.seq + 1 }
    }
  ])
})

it('never asks a watermark host to prune, and drops nothing here either', async () => {
  const bot = botWith('order-3', { x: { seen: 2, unread: 4 } })
  start(bot)
  expect(queueBotItemMarkPrunes(bot, { [key('order-3', 'x')]: { seen: 2, unread: 4 } }, 1)).toBe(
    true
  )
  await vi.advanceTimersByTimeAsync(5_000)
  expect(rpc).not.toHaveBeenCalled()
  expect(useAppStore.getState().botItemActivityMarks).toEqual({
    [key('order-3', 'x')]: { seen: 2, unread: 4 }
  })
})

it("holds a reply's marks, absences included, over lists sent before it, and retires it at the next", async () => {
  const bot = botWith('order-4', { a: { seen: 4 }, b: { seen: 5 } })
  start(bot)
  // The host's whole map after the call: b gone there (its item closed), c read; its cursor moved to e6.
  rpc.mockResolvedValue({ seenEventId: 'e6', marks: { a: { seen: 4 }, c: { seen: 7 } } })
  const before = sendBotHostLinkRead('local').sent
  applyBotItemMarkEdits({ [key('order-4', 'c')]: { seen: 7 } })
  await vi.advanceTimersByTimeAsync(100)
  expect(sentParams()[0]).toMatchObject({ intent: { seq: expect.any(Number) } })
  const marks = () => readBotItemMarksForBot(bot)
  expect(marks()).toEqual({ a: { seen: 4 }, c: { seen: 7 } })
  expect(readBotItemsSeen(bot)).toBe(6)

  // A list sent before the reply still shows b: it says nothing newer.
  listFromWatermarkHost([{ ...bot, itemActivityMarks: { a: { seen: 4 }, b: { seen: 5 } } }], before)
  expect(marks()).toEqual({ a: { seen: 4 }, c: { seen: 7 } })

  // A list sent after it says everything about the bot.
  listFromWatermarkHost(
    [{ ...bot, itemActivityMarks: { a: { seen: 4 }, b: { seen: 9 } } }],
    sendBotHostLinkRead('local').sent
  )
  expect(marks()).toEqual({ a: { seen: 4 }, b: { seen: 9 } })
  // The store mirrors it for display.
  expect(useAppStore.getState().botItemActivityMarks).toEqual({
    [key('order-4', 'a')]: { seen: 4 },
    [key('order-4', 'b')]: { seen: 9 }
  })
})

it('a newer list that changes nothing shown still retires the held reply, and tells its readers', async () => {
  const bot = botWith('order-5', { a: { seen: 4 } })
  start(bot)
  rpc.mockResolvedValue({ marks: { a: { seen: 4 }, c: { seen: 7 } } })
  applyBotItemMarkEdits({ [key('order-5', 'c')]: { seen: 7 } })
  await vi.advanceTimersByTimeAsync(100)
  expect(readBotItemMarksForBot(bot)).toEqual({ a: { seen: 4 }, c: { seen: 7 } })
  const told = vi.fn()
  const stopHearing = subscribeBotItemMarkOverlay(told)

  // The host never had c (its call was lost after all): the same list, read after the reply, says so.
  listFromWatermarkHost([bot], sendBotHostLinkRead('local').sent)
  stopHearing()
  expect(told).toHaveBeenCalled()
  expect(readBotItemMarksForBot(bot)).toEqual({ a: { seen: 4 } })
})

it('a mark refused as item_changed is never sent again under its number; the host record decides', async () => {
  const bot = botWith('order-6', { a: { seen: 4 } })
  start(bot)
  // The first send applied but its reply was lost; the host refuses the resend under the same number.
  rpc
    .mockRejectedValueOnce(new Error('connection lost'))
    .mockRejectedValueOnce(
      new RuntimeRpcCallError({ id: 'r', ok: false, error: { code: 'item_changed', message: 'x' } })
    )
  applyBotItemMarkEdits({ [key('order-6', 'a')]: { seen: 4, unread: 4 } })
  await vi.advanceTimersByTimeAsync(100)
  await vi.advanceTimersByTimeAsync(2_000)
  const [first, resend] = sentParams()
  expect(resend).toEqual(first)
  await vi.advanceTimersByTimeAsync(300_000)
  expect(rpc).toHaveBeenCalledTimes(2)
  // Nothing of it is held over the host's record, so the host's next list decides the row.
  expect(readBotItemMarksForBot(bot)).toEqual({ a: { seen: 4 } })
  listFromWatermarkHost(
    [{ ...bot, itemActivityMarks: { a: { seen: 4, unread: 4 } } }],
    sendBotHostLinkRead('local').sent
  )
  expect(readBotItemMarksForBot(bot)).toEqual({ a: { seen: 4, unread: 4 } })

  // A later decision goes under a new number.
  rpc.mockResolvedValue({ marks: { a: { seen: 4 } } })
  applyBotItemMarkEdits({ [key('order-6', 'a')]: { seen: 4 } })
  await vi.advanceTimersByTimeAsync(100)
  expect(sentParams()[2]).toEqual({
    botId: 'order-6',
    marks: { a: { seen: 4 } },
    intent: { client: first.intent.client, seq: first.intent.seq + 1 }
  })
})

it('sends a host that keeps no watermark its marks with no place in the order', async () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = { id: 'order-5', hostId: 'local', itemActivityMarks: {} } as Bot
  vi.useFakeTimers()
  publishBots([bot], { threadReplies: false, webhooks: undefined })
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  stop = startBotItemMarkHostSync()
  rpc.mockResolvedValue({ marks: { a: { seen: 2 } } })
  useAppStore.getState().applyBotItemActivityMarks({ [key('order-5', 'a')]: { seen: 2 } })
  await vi.advanceTimersByTimeAsync(100)
  expect(sentParams()).toEqual([{ botId: 'order-5', marks: { a: { seen: 2 } } }])
})

it('an edit longer than one call goes in calls one after another, each under its own number, and all of it lands', async () => {
  const bot = botWith('long-1', {})
  start(bot)
  // The host as it fences: a call numbered at or below one it applied changes nothing.
  const host: {
    fence: BotItemIntentFence | undefined
    marks: Record<string, BotItemActivityMark | null>
    open: number
    mostOpen: number
  } = { fence: undefined, marks: {}, open: 0, mostOpen: 0 }
  rpc.mockImplementation(
    async (
      _bot,
      _method,
      params: { marks: Record<string, BotItemActivityMark | null>; intent?: BotItemIntent }
    ) => {
      host.open += 1
      host.mostOpen = Math.max(host.mostOpen, host.open)
      // Held open a few turns: a second call sent alongside would be open now too.
      for (let turn = 0; turn < 5; turn += 1) {
        await Promise.resolve()
      }
      host.open -= 1
      if (params.intent && isBotItemIntentStale(host.fence, params.intent)) {
        throw new RuntimeRpcCallError({
          id: 'r',
          ok: false,
          error: { code: 'item_changed', message: 'x' }
        })
      }
      Object.assign(host.marks, params.marks)
      host.fence = params.intent
        ? (advanceBotItemIntentFence(host.fence, params.intent) ?? host.fence)
        : host.fence
      return { marks: host.marks }
    }
  )
  const edits: Record<string, BotItemActivityMark> = {}
  for (let n = 1; n <= 501; n += 1) {
    edits[key('long-1', `u${n}`)] = { seen: n }
  }
  applyBotItemMarkEdits(edits)
  await vi.advanceTimersByTimeAsync(2_000)

  expect(Object.keys(host.marks)).toHaveLength(501)
  const calls: { marks: object; intent?: BotItemIntent }[] = sentParams()
  expect(calls.map((call) => Object.keys(call.marks).length)).toEqual([500, 1])
  expect(calls[1].intent?.seq).toBeGreaterThan(calls[0].intent?.seq ?? Infinity)
  expect(host.mostOpen).toBe(1)
})

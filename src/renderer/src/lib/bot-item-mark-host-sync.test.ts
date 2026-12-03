import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Bot } from '../../../shared/bot-types'
import {
  mergeBotItemActivityMarks,
  type BotItemActivityMark
} from '../../../shared/bots/bot-item-activity-marks'
import type { BotItem } from '../../../shared/bots/bot-items'
import {
  clearBotItemMarkPatch,
  readBotItemMarkPatch
} from '@/components/activity/inbox/activity-inbox-bot-item-marks'
import { publishBotNeedsYou, publishBots } from './bot-catalog-snapshot'
import { beginBotHostUpdate } from './bot-host-refresh'
import { startBotItemMarkHostSync } from './bot-item-mark-host-sync'
import { countAnswerHolds } from './bot-item-mark-host-rpc'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-hosts', () => ({ callBotRpc: rpc, botHostTarget: () => ({ kind: 'local' }) }))
// The host's bot list, as the real refresh after each send (or another edit of the host) reads it.
const listedBots = vi.hoisted(() => vi.fn((): unknown[] => []))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string) =>
    method === 'bots.list' ? { bots: listedBots(), threadReplies: false } : undefined
}))

const LIST_ANSWER = { threadReplies: false, webhooks: undefined }
// A host mark this window adopted: another device's read of e8, from before it re-marked e8 unread.
const adoptedRead: Record<string, BotItemActivityMark> = { item: { seen: 8 } }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the clear patch reads only othersLastEventId.
const atEvent = (id: number) => ({ othersLastEventId: `e${id}` }) as BotItem

/** A bot on this computer's host whose list reads answer with `marks()`. */
function hostBot(id: string, marks: () => Record<string, BotItemActivityMark>): Bot {
  listedBots.mockImplementation(() => [{ ...bot, itemActivityMarks: marks() }])
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = { id, hostId: 'local', itemActivityMarks: marks() } as Bot
  return bot
}

afterEach(() => {
  publishBots([])
  rpc.mockReset()
  listedBots.mockReset()
  listedBots.mockImplementation(() => [])
  vi.useRealTimers()
})

it('delivers the newest item mark after an older send fails without adopting stale host marks', async () => {
  vi.useFakeTimers()
  const key = 'local\u0000retry-bot\u0000item'
  let hostMarks: Record<string, BotItemActivityMark> = { item: { seen: 1 } }
  const bot = hostBot('retry-bot', () => hostMarks)
  publishBots([bot])
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  const failedSend = Promise.withResolvers<void>()
  let first = true
  rpc.mockImplementation(
    async (_bot, _method, params: { marks: Record<string, BotItemActivityMark | null> }) => {
      if (first) {
        first = false
        await failedSend.promise
      }
      hostMarks = mergeBotItemActivityMarks(hostMarks, params.marks)
    }
  )
  const stop = startBotItemMarkHostSync()
  try {
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 1 } })
    useAppStore.getState().applyBotItemActivityMarks({ [key]: { seen: 2 } })
    await vi.advanceTimersByTimeAsync(100)
    useAppStore.getState().applyBotItemActivityMarks({ [key]: { seen: 3, unread: 3 } })
    await vi.advanceTimersByTimeAsync(100)
    failedSend.reject(new Error('offline'))
    await vi.advanceTimersByTimeAsync(0)
    publishBots([{ ...bot, itemActivityMarks: { item: { seen: 2 } } }])
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 3, unread: 3 } })
    await vi.advanceTimersByTimeAsync(2_000)
    expect(hostMarks).toEqual({ item: { seen: 3, unread: 3 } })
    publishBots([{ ...bot, itemActivityMarks: hostMarks }])
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 3, unread: 3 } })
  } finally {
    stop()
  }
})

it("keeps another device's clear and newer unread when this one reads from a stale list", async () => {
  vi.useFakeTimers()
  const prefix = 'local\u0000race-bot\u0000'
  let hostMarks: Record<string, BotItemActivityMark> = { a: { seen: 5 }, b: { seen: 5 } }
  const bot = hostBot('race-bot', () => hostMarks)
  publishBots([bot])
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  rpc.mockImplementation(
    async (_bot, _method, params: { marks: Record<string, BotItemActivityMark | null> }) => {
      hostMarks = mergeBotItemActivityMarks(hostMarks, params.marks)
    }
  )
  const stop = startBotItemMarkHostSync()
  try {
    // Another device clears `a` at e7 and reads then re-marks `b` unread at e8; this one hasn't re-read the bot.
    hostMarks = { a: { seen: 5, cleared: 7 }, b: { seen: 8, unread: 8 } }
    const local = useAppStore.getState().botItemActivityMarks
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the patch reads only othersLastEventId.
    const at7 = { othersLastEventId: 'e7' } as BotItem
    useAppStore.getState().applyBotItemActivityMarks({
      [`${prefix}a`]: readBotItemMarkPatch(local[`${prefix}a`], at7),
      [`${prefix}b`]: readBotItemMarkPatch(local[`${prefix}b`], at7)
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(hostMarks).toEqual({ a: { seen: 7, cleared: 7 }, b: { seen: 8, unread: 8 } })
    publishBots([{ ...bot, itemActivityMarks: hostMarks }])
    expect(useAppStore.getState().botItemActivityMarks).toEqual({
      [`${prefix}a`]: { seen: 7, cleared: 7 },
      [`${prefix}b`]: { seen: 8, unread: 8 }
    })
  } finally {
    stop()
  }
})

it("adopts the host's answer when its merge changes nothing, but not over a newer edit", async () => {
  vi.useFakeTimers()
  const key = 'local\u0000noop-bot\u0000item'
  let host: Record<string, BotItemActivityMark> = { item: { seen: 5, cleared: 7 } }
  const bot = hostBot('noop-bot', () => host)
  publishBots([bot])
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  const answer = { current: Promise.withResolvers<void>() }
  rpc.mockImplementation(
    async (_bot, _method, params: { marks: Record<string, BotItemActivityMark | null> }) => {
      await answer.current.promise
      host = mergeBotItemActivityMarks(host, params.marks)
      // An unchanged bot is no write and no notice: the list read after the send publishes nothing new.
      return { marks: host }
    }
  )
  const stop = startBotItemMarkHostSync()
  try {
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 5, cleared: 7 } })
    // Re-marked unread on the opened row another device cleared through e7: the host declines it.
    useAppStore.getState().applyBotItemActivityMarks({ [key]: { seen: 5, cleared: 7, unread: 7 } })
    await vi.advanceTimersByTimeAsync(100)
    answer.current.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(host).toEqual({ item: { seen: 5, cleared: 7 } })
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 5, cleared: 7 } })

    // A newer edit made while a send is out keeps its value when the older send's answer lands.
    answer.current = Promise.withResolvers<void>()
    useAppStore.getState().applyBotItemActivityMarks({ [key]: { seen: 9, cleared: 7 } })
    await vi.advanceTimersByTimeAsync(100)
    useAppStore.getState().applyBotItemActivityMarks({ [key]: { seen: 10, cleared: 7 } })
    answer.current.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 10, cleared: 7 } })
    await vi.advanceTimersByTimeAsync(100)
    expect(host).toEqual({ item: { seen: 10, cleared: 7 } })
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 10, cleared: 7 } })
  } finally {
    stop()
  }
})

it("holds an adopted answer over the bot list's older mark until a list read lands after it", async () => {
  vi.useFakeTimers()
  const key = 'local\u0000hold-bot\u0000item'
  // Another device cleared e7; this window's list still has the read from before.
  let host: Record<string, BotItemActivityMark> = { item: { seen: 5, cleared: 7 } }
  const bot = hostBot('hold-bot', () => host)
  publishBots([{ ...bot, itemActivityMarks: { item: { seen: 5 } } }], LIST_ANSWER)
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  rpc.mockImplementation(
    async (_bot, _method, params: { marks: Record<string, BotItemActivityMark | null> }) => {
      host = mergeBotItemActivityMarks(host, params.marks)
      return { marks: host }
    }
  )
  const stop = startBotItemMarkHostSync()
  // A settings edit of the same host is out: list reads wait for it.
  const endSettings = beginBotHostUpdate('local')
  try {
    useAppStore.getState().applyBotItemActivityMarks({ [key]: { seen: 7 } })
    await vi.advanceTimersByTimeAsync(100)
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 7, cleared: 7 } })
    expect(countAnswerHolds()).toBe(1)
    // An items notice's Needs you counts tell every bot reader again, with the list from before the send.
    publishBotNeedsYou('local', { counts: { 'hold-bot': 1 }, at: 1 })
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 7, cleared: 7 } })
    // The settings edit lands; the list read after it decides, and ends the hold.
    await endSettings()
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 7, cleared: 7 } })
    expect(countAnswerHolds()).toBe(0)
  } finally {
    stop()
  }
})

it('lets the list read after another edit of the host decide, even one that changes nothing', async () => {
  vi.useFakeTimers()
  const key = 'local\u0000reread-bot\u0000item'
  let host: Record<string, BotItemActivityMark> = { item: { seen: 5, unread: 5 } }
  const bot = hostBot('reread-bot', () => host)
  publishBots([bot], LIST_ANSWER)
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  rpc.mockImplementation(
    async (_bot, _method, params: { marks: Record<string, BotItemActivityMark | null> }) => {
      host = mergeBotItemActivityMarks(host, params.marks)
      return { marks: host }
    }
  )
  const stop = startBotItemMarkHostSync()
  const endSettings = beginBotHostUpdate('local')
  try {
    const local = useAppStore.getState().botItemActivityMarks[key]
    useAppStore
      .getState()
      .applyBotItemActivityMarks({ [key]: readBotItemMarkPatch(local, atEvent(5)) })
    await vi.advanceTimersByTimeAsync(100)
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 5 } })
    // Another device re-marks it unread: the host's list reads as it did before this window's read.
    host = mergeBotItemActivityMarks(host, { item: { seen: 5, unread: 5 } })
    await endSettings()
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 5, unread: 5 } })
    expect(countAnswerHolds()).toBe(0)
  } finally {
    stop()
  }
})

it('drops the holds of a bot no longer listed', async () => {
  vi.useFakeTimers()
  const key = 'local\u0000gone-bot\u0000item'
  let host: Record<string, BotItemActivityMark> = { item: { seen: 5, cleared: 7 } }
  const bot = hostBot('gone-bot', () => host)
  publishBots([{ ...bot, itemActivityMarks: { item: { seen: 5 } } }], LIST_ANSWER)
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  rpc.mockImplementation(
    async (_bot, _method, params: { marks: Record<string, BotItemActivityMark | null> }) => {
      host = mergeBotItemActivityMarks(host, params.marks)
      return { marks: host }
    }
  )
  const stop = startBotItemMarkHostSync()
  const endSettings = beginBotHostUpdate('local')
  try {
    useAppStore.getState().applyBotItemActivityMarks({ [key]: { seen: 7 } })
    await vi.advanceTimersByTimeAsync(100)
    expect(countAnswerHolds()).toBe(1)
    publishBots([])
    expect(countAnswerHolds()).toBe(0)
  } finally {
    stop()
    await endSettings()
  }
})

it('keeps a still-queued read when a clear of an older event follows it, here and on the wire', async () => {
  vi.useFakeTimers()
  const key = 'local\u0000queued-read-bot\u0000item'
  let host: Record<string, BotItemActivityMark> = { item: { seen: 5 } }
  const bot = hostBot('queued-read-bot', () => host)
  publishBots([bot], LIST_ANSWER)
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  rpc.mockImplementation(
    async (_bot, _method, params: { marks: Record<string, BotItemActivityMark | null> }) => {
      host = mergeBotItemActivityMarks(host, params.marks)
      return { marks: host }
    }
  )
  const stop = startBotItemMarkHostSync()
  try {
    const marks = () => useAppStore.getState().botItemActivityMarks
    // Reads e8, then clears a row still listed at e7, before the read goes out.
    useAppStore.getState().applyBotItemActivityMarks({
      [key]: readBotItemMarkPatch(marks()[key], atEvent(8))
    })
    useAppStore.getState().applyBotItemActivityMarks({
      [key]: clearBotItemMarkPatch(marks()[key], atEvent(7))
    })
    expect(marks()).toEqual({ [key]: { seen: 8, cleared: 7 } })
    await vi.advanceTimersByTimeAsync(100)
    expect(rpc).toHaveBeenLastCalledWith(
      expect.anything(),
      'bots.items.owner.mark',
      { botId: 'queued-read-bot', marks: { item: { seen: 8, cleared: 7 } } },
      expect.anything()
    )
    expect(marks()).toEqual({ [key]: { seen: 8, cleared: 7 } })

    // A read whose send failed counts as this window's too until the host shows it.
    let fail = true
    rpc.mockImplementation(
      async (_bot, _method, params: { marks: Record<string, BotItemActivityMark | null> }) => {
        if (fail) {
          fail = false
          throw new Error('offline')
        }
        host = mergeBotItemActivityMarks(host, params.marks)
        return { marks: host }
      }
    )
    useAppStore.getState().applyBotItemActivityMarks({
      [key]: readBotItemMarkPatch(marks()[key], atEvent(10))
    })
    await vi.advanceTimersByTimeAsync(100)
    useAppStore.getState().applyBotItemActivityMarks({
      [key]: clearBotItemMarkPatch(marks()[key], atEvent(9))
    })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(host).toEqual({ item: { seen: 10, cleared: 9 } })
    expect(marks()).toEqual({ [key]: { seen: 10, cleared: 9 } })
  } finally {
    stop()
  }
})

it("keeps another device's newer unread through a clear retried after a lost answer", async () => {
  vi.useFakeTimers()
  const key = 'local\u0000retry-clear-bot\u0000item'
  // Another device read e8 and re-marked it unread; this window adopted the read only, its list at e7.
  let host: Record<string, BotItemActivityMark> = { item: { seen: 8, unread: 8 } }
  const bot = hostBot('retry-clear-bot', () => host)
  publishBots([{ ...bot, itemActivityMarks: adoptedRead }], LIST_ANSWER)
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  let sends = 0
  rpc.mockImplementation(
    async (_bot, _method, params: { marks: Record<string, BotItemActivityMark | null> }) => {
      sends += 1
      host = mergeBotItemActivityMarks(host, params.marks)
      if (sends === 1) {
        throw new Error('the answer was lost')
      }
      return { marks: host }
    }
  )
  const stop = startBotItemMarkHostSync()
  try {
    const local = useAppStore.getState().botItemActivityMarks[key]
    useAppStore
      .getState()
      .applyBotItemActivityMarks({ [key]: clearBotItemMarkPatch(local, atEvent(7)) })
    await vi.advanceTimersByTimeAsync(100)
    expect(host).toEqual({ item: { seen: 8, cleared: 7, unread: 8 } })
    await vi.advanceTimersByTimeAsync(5_000)
    expect(sends).toBe(2)
    // This window keeps its read; the clear goes out with none past e7, both times.
    expect(rpc.mock.calls.map((call) => call[2])).toEqual([
      { botId: 'retry-clear-bot', marks: { item: { seen: 7, cleared: 7 } } },
      { botId: 'retry-clear-bot', marks: { item: { seen: 7, cleared: 7 } } }
    ])
    expect(host).toEqual({ item: { seen: 8, cleared: 7, unread: 8 } })
    expect(useAppStore.getState().botItemActivityMarks).toEqual({
      [key]: { seen: 8, cleared: 7, unread: 8 }
    })
  } finally {
    stop()
  }
})

it('drops the unread a read reaches when it goes out batched with an earlier clear', async () => {
  vi.useFakeTimers()
  const key = 'local\u0000batched-bot\u0000item'
  let host: Record<string, BotItemActivityMark> = { item: { seen: 8, unread: 8 } }
  const bot = hostBot('batched-bot', () => host)
  // This window's list has its own older read, e5: e8 shows unread here once listed.
  publishBots([{ ...bot, itemActivityMarks: { item: { seen: 5 } } }], LIST_ANSWER)
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  rpc.mockImplementation(
    async (_bot, _method, params: { marks: Record<string, BotItemActivityMark | null> }) => {
      host = mergeBotItemActivityMarks(host, params.marks)
      return { marks: host }
    }
  )
  const stop = startBotItemMarkHostSync()
  try {
    const marks = () => useAppStore.getState().botItemActivityMarks
    // Clears e7, then the list shows e8 (back, unread) and this window reads it, all in one send.
    useAppStore.getState().applyBotItemActivityMarks({
      [key]: clearBotItemMarkPatch(marks()[key], atEvent(7))
    })
    useAppStore.getState().applyBotItemActivityMarks({
      [key]: readBotItemMarkPatch(marks()[key], atEvent(8))
    })
    await vi.advanceTimersByTimeAsync(100)
    expect(rpc).toHaveBeenLastCalledWith(
      expect.anything(),
      'bots.items.owner.mark',
      { botId: 'batched-bot', marks: { item: { seen: 8, cleared: 7 } } },
      expect.anything()
    )
    expect(host).toEqual({ item: { seen: 8, cleared: 7 } })
    expect(marks()).toEqual({ [key]: { seen: 8, cleared: 7 } })
  } finally {
    stop()
  }
})

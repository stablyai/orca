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
import { startBotItemMarkHostSync } from './bot-item-mark-host-sync'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-hosts', () => ({ callBotRpc: rpc }))
// The bot list read that follows a send; by default held back, as while another edit of the host is out.
const listReadAfterSend = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('@/lib/bot-host-refresh', () => ({
  beginBotHostUpdate: () => () => listReadAfterSend()
}))

const LIST_ANSWER = { threadReplies: false, webhooks: undefined }
// A host mark this window adopted: another device's read of e8, from before it re-marked e8 unread.
const adoptedRead: Record<string, BotItemActivityMark> = { item: { seen: 8 } }
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the clear patch reads only othersLastEventId.
const atEvent = (id: number) => ({ othersLastEventId: `e${id}` }) as BotItem

afterEach(() => {
  publishBots([])
  listReadAfterSend.mockReset()
  listReadAfterSend.mockImplementation(async () => {})
  vi.useRealTimers()
})

it('delivers the newest item mark after an older send fails without adopting stale host marks', async () => {
  vi.useFakeTimers()
  const key = 'local\u0000retry-bot\u0000item'
  let hostMarks: Record<string, BotItemActivityMark> = { item: { seen: 1 } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = { id: 'retry-bot', hostId: 'local', itemActivityMarks: hostMarks } as Bot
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = { id: 'race-bot', hostId: 'local', itemActivityMarks: hostMarks } as Bot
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
  const hostMarks: Record<string, BotItemActivityMark> = { item: { seen: 5, cleared: 7 } }
  let host = hostMarks
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = { id: 'noop-bot', hostId: 'local', itemActivityMarks: hostMarks } as Bot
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
  const listed: Record<string, BotItemActivityMark> = { item: { seen: 5 } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = { id: 'hold-bot', hostId: 'local', itemActivityMarks: listed } as Bot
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
    useAppStore.getState().applyBotItemActivityMarks({ [key]: { seen: 7 } })
    await vi.advanceTimersByTimeAsync(100)
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 7, cleared: 7 } })
    // An items notice's Needs you counts tell every bot reader again, with the list from before the send.
    publishBotNeedsYou('local', { counts: { 'hold-bot': 1 }, at: 1 })
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 7, cleared: 7 } })
    // A list read that lands decides, here with the host's merge.
    publishBots([{ ...bot, itemActivityMarks: host }], LIST_ANSWER)
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 7, cleared: 7 } })
  } finally {
    stop()
  }
})

it('lets the read after a send decide, even one that changes nothing in the list', async () => {
  vi.useFakeTimers()
  const key = 'local\u0000reread-bot\u0000item'
  const listed: Record<string, BotItemActivityMark> = { item: { seen: 5, unread: 5 } }
  let host: Record<string, BotItemActivityMark> = listed
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = { id: 'reread-bot', hostId: 'local', itemActivityMarks: listed } as Bot
  publishBots([bot], LIST_ANSWER)
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  rpc.mockImplementation(
    async (_bot, _method, params: { marks: Record<string, BotItemActivityMark | null> }) => {
      host = mergeBotItemActivityMarks(host, params.marks)
      return { marks: host }
    }
  )
  // Another device re-marks it unread before the read after the send: the list reads as it did.
  listReadAfterSend.mockImplementation(async () => {
    host = mergeBotItemActivityMarks(host, { item: { seen: 5, unread: 5 } })
    publishBots([{ ...bot, itemActivityMarks: host }], LIST_ANSWER)
  })
  const stop = startBotItemMarkHostSync()
  try {
    const local = useAppStore.getState().botItemActivityMarks[key]
    useAppStore
      .getState()
      .applyBotItemActivityMarks({ [key]: readBotItemMarkPatch(local, atEvent(5)) })
    await vi.advanceTimersByTimeAsync(100)
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 5, unread: 5 } })
  } finally {
    stop()
  }
})

it("keeps another device's newer unread through a clear retried after a lost answer", async () => {
  vi.useFakeTimers()
  const key = 'local\u0000retry-clear-bot\u0000item'
  // Another device read e8 and re-marked it unread; this window adopted the read only, its list at e7.
  let host: Record<string, BotItemActivityMark> = { item: { seen: 8, unread: 8 } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = {
    id: 'retry-clear-bot',
    hostId: 'local',
    itemActivityMarks: adoptedRead
  } as Bot
  publishBots([bot], LIST_ANSWER)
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = {
    id: 'batched-bot',
    hostId: 'local',
    itemActivityMarks: adoptedRead
  } as Bot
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

import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Bot } from '../../../shared/bot-types'
import {
  mergeBotItemActivityMarks,
  type BotItemActivityMark
} from '../../../shared/bots/bot-item-activity-marks'
import type { BotItem } from '../../../shared/bots/bot-items'
import { readBotItemMarkPatch } from '@/components/activity/inbox/activity-inbox-bot-item-marks'
import { publishBots } from './bot-catalog-snapshot'
import { startBotItemMarkHostSync } from './bot-item-mark-host-sync'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-hosts', () => ({ callBotRpc: rpc }))

afterEach(() => {
  publishBots([])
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

it('takes the bot list over the answer for a mark the list moved while the send was out', async () => {
  vi.useFakeTimers()
  const key = 'local\u0000moved-bot\u0000item'
  let host: Record<string, BotItemActivityMark> = { item: { seen: 5 } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = { id: 'moved-bot', hostId: 'local', itemActivityMarks: host } as Bot
  publishBots([bot])
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  const answer = Promise.withResolvers<void>()
  rpc.mockImplementation(
    async (_bot, _method, params: { marks: Record<string, BotItemActivityMark | null> }) => {
      host = mergeBotItemActivityMarks(host, params.marks)
      const answered = host
      await answer.promise
      return { marks: answered }
    }
  )
  const stop = startBotItemMarkHostSync()
  try {
    useAppStore.getState().applyBotItemActivityMarks({ [key]: { seen: 7 } })
    await vi.advanceTimersByTimeAsync(100)
    // Another device clears it after this merge; its notice's list read lands before this answer.
    host = mergeBotItemActivityMarks(host, { item: { seen: 7, cleared: 7 } })
    publishBots([{ ...bot, itemActivityMarks: host }])
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 7 } })
    answer.resolve()
    await vi.advanceTimersByTimeAsync(0)
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 7, cleared: 7 } })
  } finally {
    stop()
  }
})

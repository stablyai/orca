import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Bot } from '../../../shared/bot-types'
import type { BotItemsListRead } from '../../../shared/bots/bot-item-schema'
import {
  applyBotItemActivityMarkPrunes,
  mergeBotItemActivityMarks,
  type BotItemActivityMark,
  type BotItemActivityMarkPrune
} from '../../../shared/bots/bot-item-activity-marks'
import { publishBots } from './bot-catalog-snapshot'
import { queueBotItemMarkPrunes, startBotItemMarkHostSync } from './bot-item-mark-host-sync'

const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-hosts', () => ({ callBotRpc: rpc }))

afterEach(() => {
  publishBots([])
  rpc.mockReset()
  vi.useRealTimers()
})

/** A list read: the sync keys its prunes on the read's identity only. */
const listRead = (): BotItemsListRead => ({ items: [], counts: {}, seenEventId: 'e0' })

type MarkCall = {
  marks: Record<string, BotItemActivityMark | null>
  prunes?: Record<string, BotItemActivityMarkPrune>
}

/** A host keeping `hostMarks`, applying each call as `bots.items.owner.mark` does; `needsYou` its Needs you items. */
function fakeHost(state: { marks: Record<string, BotItemActivityMark> }, needsYou: Set<string>) {
  rpc.mockImplementation(async (_bot, _method, params: MarkCall) => {
    state.marks = {
      ...applyBotItemActivityMarkPrunes(
        mergeBotItemActivityMarks(state.marks, params.marks),
        params.prunes ?? {},
        needsYou
      )
    }
  })
}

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

it('sends an inferred prune as a condition, so a mark another device wrote before it landed survives', async () => {
  vi.useFakeTimers()
  const key = 'local\u0000prune-bot\u0000x'
  const host: { marks: Record<string, BotItemActivityMark> } = { marks: { x: { unread: 5 } } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = { id: 'prune-bot', hostId: 'local', itemActivityMarks: host.marks } as Bot
  publishBots([bot])
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  fakeHost(host, new Set())
  const stop = startBotItemMarkHostSync()
  try {
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { unread: 5 } })
    const list = listRead()
    // This window's list lacks x, so it prunes the mark it holds; nothing changes here until the host says so.
    expect(
      queueBotItemMarkPrunes(bot, { [key]: { from: { unread: 5 }, to: null, gone: true } }, list)
    ).toBe(true)
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { unread: 5 } })
    // Before the queued prune goes, x comes back to Needs you and another device marks it again.
    host.marks = { x: { unread: 9 } }
    await vi.advanceTimersByTimeAsync(100)
    expect(rpc).toHaveBeenCalledTimes(1)
    expect(host.marks).toEqual({ x: { unread: 9 } })
    publishBots([{ ...bot, itemActivityMarks: host.marks }])
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { unread: 9 } })
  } finally {
    stop()
  }
})

it('lands a prune that still holds, adopts the result, and sends a refused one once per list read', async () => {
  vi.useFakeTimers()
  const gone = 'local\u0000prune-bot-2\u0000gone'
  const asking = 'local\u0000prune-bot-2\u0000asking'
  const host: { marks: Record<string, BotItemActivityMark> } = {
    marks: { gone: { cleared: 3 }, asking: { unread: 4 } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = { id: 'prune-bot-2', hostId: 'local', itemActivityMarks: host.marks } as Bot
  publishBots([bot])
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  // `asking` is still in Needs you on the host: a list that lacks it was read too early.
  fakeHost(host, new Set(['asking']))
  const stop = startBotItemMarkHostSync()
  try {
    const list = listRead()
    const prunes = {
      [gone]: { from: { cleared: 3 }, to: null, gone: true },
      [asking]: { from: { unread: 4 }, to: null, gone: true }
    }
    queueBotItemMarkPrunes(bot, prunes, list)
    await vi.advanceTimersByTimeAsync(100)
    expect(host.marks).toEqual({ asking: { unread: 4 } })
    publishBots([{ ...bot, itemActivityMarks: host.marks }])
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [asking]: { unread: 4 } })
    // The same list asks again: nothing is sent.
    queueBotItemMarkPrunes(bot, { [asking]: prunes[asking] }, list)
    await vi.advanceTimersByTimeAsync(100)
    expect(rpc).toHaveBeenCalledTimes(1)
    // A later read of the list may ask once more.
    queueBotItemMarkPrunes(bot, { [asking]: prunes[asking] }, listRead())
    await vi.advanceTimersByTimeAsync(100)
    expect(rpc).toHaveBeenCalledTimes(2)
    expect(host.marks).toEqual({ asking: { unread: 4 } })
  } finally {
    stop()
  }
})

it('leaves prunes to the caller while the sync is stopped', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sync only reads these bot fields.
  const bot = { id: 'b', hostId: 'local', itemActivityMarks: {} } as Bot
  expect(queueBotItemMarkPrunes(bot, {}, listRead())).toBe(false)
})

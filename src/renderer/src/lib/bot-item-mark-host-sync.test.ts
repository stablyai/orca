import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Bot } from '../../../shared/bot-types'
import {
  mergeBotItemActivityMarks,
  prunedBotItemActivityMark,
  type BotItemActivityMark,
  type BotItemMarkFacts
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

type MarkCall = { marks: Record<string, BotItemActivityMark | null>; prune?: string[] }

/** A host applying each call as `bots.items.owner.mark` does, with `facts` its items as they are now; while
 *  `unverified` is above 0 its items read fails, the prunes unchecked. */
function fakeHost(
  state: { marks: Record<string, BotItemActivityMark>; unverified?: number },
  facts: Record<string, BotItemMarkFacts | null>
) {
  rpc.mockImplementation(async (_bot, _method, params: MarkCall) => {
    const next = mergeBotItemActivityMarks(state.marks, params.marks)
    if (params.prune && (state.unverified ?? 0) > 0) {
      state.unverified! -= 1
      state.marks = next
      return { marks: next, pruneUnverified: true }
    }
    for (const uid of params.prune ?? []) {
      if (Object.hasOwn(next, uid) && !Object.hasOwn(params.marks, uid)) {
        const pruned = prunedBotItemActivityMark(next[uid], facts[uid] ?? null, null)
        if (pruned) {
          next[uid] = pruned
        } else {
          delete next[uid]
        }
      }
    }
    state.marks = next
    return { marks: next }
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

it('asks the host to prune in a call of its own, and a mark restored to the same value meanwhile survives', async () => {
  vi.useFakeTimers()
  const key = 'local\u0000prune-bot\u0000x'
  const host: { marks: Record<string, BotItemActivityMark> } = {
    marks: { x: { seen: 4, unread: 4 } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = { id: 'prune-bot', hostId: 'local', itemActivityMarks: host.marks } as Bot
  publishBots([bot])
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  // x is listed on the host, its unread still on its newest event.
  fakeHost(host, { x: { othersLast: 4, listed: true } })
  const stop = startBotItemMarkHostSync()
  try {
    // This window holds x snoozed, so it asks to drop x's unread; nothing changes here until the host says so.
    expect(queueBotItemMarkPrunes(bot, { [key]: { seen: 4, unread: 4 } }, 1)).toBe(true)
    // Before the ask goes, another device reads x and marks it unread again: the same value as before.
    host.marks = { x: { seen: 4 } }
    host.marks = { x: { seen: 4, unread: 4 } }
    await vi.advanceTimersByTimeAsync(100)
    expect(rpc.mock.calls.map((call) => call[2])).toEqual([
      { botId: 'prune-bot', marks: {}, prune: ['x'] }
    ])
    expect(host.marks).toEqual({ x: { seen: 4, unread: 4 } })
    expect(useAppStore.getState().botItemActivityMarks).toEqual({ [key]: { seen: 4, unread: 4 } })
  } finally {
    stop()
  }
})

it('drops a queued ask when this window edits the item, and asks once per list read', async () => {
  vi.useFakeTimers()
  const gone = 'local\u0000prune-bot-2\u0000gone'
  const edited = 'local\u0000prune-bot-2\u0000edited'
  const host: { marks: Record<string, BotItemActivityMark> } = {
    marks: { gone: { cleared: 3 }, edited: { cleared: 3 } }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = { id: 'prune-bot-2', hostId: 'local', itemActivityMarks: host.marks } as Bot
  publishBots([bot])
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  fakeHost(host, {})
  const stop = startBotItemMarkHostSync()
  try {
    queueBotItemMarkPrunes(bot, { [gone]: { cleared: 3 }, [edited]: { cleared: 3 } }, 1)
    useAppStore.getState().applyBotItemActivityMarks({ [edited]: { cleared: 9 } })
    await vi.advanceTimersByTimeAsync(100)
    expect(rpc.mock.calls.map((call) => call[2])).toEqual([
      { botId: 'prune-bot-2', marks: { edited: { cleared: 9 } } },
      { botId: 'prune-bot-2', marks: {}, prune: ['gone'] }
    ])
    expect(host.marks).toEqual({ edited: { cleared: 9 } })
    // The same list read asks about the same mark again: nothing is sent; a later read may ask once more.
    queueBotItemMarkPrunes(bot, { [edited]: { cleared: 9 } }, 2)
    queueBotItemMarkPrunes(bot, { [edited]: { cleared: 9 } }, 2)
    await vi.advanceTimersByTimeAsync(100)
    expect(rpc).toHaveBeenCalledTimes(3)
  } finally {
    stop()
  }
})

it('asks again, backing off, when the host could not check a prune, while edits still go at once', async () => {
  vi.useFakeTimers()
  const asked = 'local\u0000prune-bot-3\u0000x'
  const edited = 'local\u0000prune-bot-3\u0000y'
  const host: { marks: Record<string, BotItemActivityMark>; unverified: number } = {
    marks: { x: { seen: 2, unread: 4 }, y: { seen: 1 } },
    unverified: 2
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
  const bot = { id: 'prune-bot-3', hostId: 'local', itemActivityMarks: host.marks } as Bot
  publishBots([bot])
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  // x is snoozed on the host: its unread no longer decides anything.
  fakeHost(host, { x: { othersLast: 4, listed: false } })
  const stop = startBotItemMarkHostSync()
  const calls = () => rpc.mock.calls.map((call) => call[2])
  const ask = { botId: 'prune-bot-3', marks: {}, prune: ['x'] }
  try {
    queueBotItemMarkPrunes(bot, { [asked]: { seen: 2, unread: 4 } }, 1)
    await vi.advanceTimersByTimeAsync(100)
    expect(calls()).toEqual([ask])
    // Unchecked: nothing pruned, and the ask waits out its backoff; an edit meanwhile goes at once, alone.
    useAppStore.getState().applyBotItemActivityMarks({ [edited]: { seen: 3 } })
    await vi.advanceTimersByTimeAsync(100)
    expect(calls()).toEqual([ask, { botId: 'prune-bot-3', marks: { y: { seen: 3 } } }])
    expect(host.marks.x).toEqual({ seen: 2, unread: 4 })
    await vi.advanceTimersByTimeAsync(1_000)
    expect(calls()).toHaveLength(3)
    // Unchecked again (at 1.1 s): the next try waits twice as long, until 3.1 s.
    await vi.advanceTimersByTimeAsync(1_800)
    expect(calls()).toHaveLength(3)
    await vi.advanceTimersByTimeAsync(100)
    expect(calls()).toEqual([ask, { botId: 'prune-bot-3', marks: { y: { seen: 3 } } }, ask, ask])
    expect(host.marks).toEqual({ x: { seen: 2 }, y: { seen: 3 } })
  } finally {
    stop()
  }
})

it('leaves prunes to the caller while the sync is stopped', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the sync only reads these bot fields.
  const bot = { id: 'b', hostId: 'local', itemActivityMarks: {} } as Bot
  expect(queueBotItemMarkPrunes(bot, {}, 1)).toBe(false)
})

import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type { Bot } from '../../../shared/bot-types'
import {
  mergeBotItemActivityMarks,
  prunedBotItemActivityMark,
  type BotItemActivityMark,
  type BotItemMarkFacts
} from '../../../shared/bots/items/bot-item-activity-marks'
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

/** A host applying each call as `bots.items.owner.mark` does, with `facts` its items as they are now; a call
 *  asking about an item with `unverified` left above 0 is answered unchecked, one count off each such item. */
function fakeHost(
  state: { marks: Record<string, BotItemActivityMark>; unverified?: Record<string, number> },
  facts: Record<string, BotItemMarkFacts | null>
) {
  rpc.mockImplementation(async (_bot, _method, params: MarkCall) => {
    const next = mergeBotItemActivityMarks(state.marks, params.marks)
    const unchecked = (params.prune ?? []).filter((uid) => (state.unverified?.[uid] ?? 0) > 0)
    if (unchecked.length > 0) {
      unchecked.forEach((uid) => (state.unverified![uid] -= 1))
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

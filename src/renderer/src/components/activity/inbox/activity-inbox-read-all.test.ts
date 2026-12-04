import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import type * as BotHosts from '@/lib/bot-hosts'
import { publishBots, readBotHostEpoch } from '@/lib/bot-catalog-snapshot'
import { startBotItemMarkHostSync } from '@/lib/bot-item-mark-host-sync'
import { applyBotItemMarkEdits } from '@/lib/bot-item-marks-for-bot'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../../../shared/bot-types'
import {
  BOT_ITEM_READ_ALL_TIMEOUT_MS,
  isBotItemReadByReadAll,
  readAllBotItems,
  resetBotItemReadAllForTest
} from './activity-inbox-read-all'

type CallOptions = { beforeSend?: () => void; signal?: AbortSignal }

type BotHostsModule = typeof BotHosts

const rpc = vi.hoisted(() => vi.fn())
const refreshes = vi.hoisted(() => vi.fn())
const toasts = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-hosts', async (original) => ({
  ...(await original<BotHostsModule>()),
  callBotRpc: rpc
}))
vi.mock('@/lib/bot-host-refresh', () => ({
  beginBotHostUpdate: () => () => Promise.resolve(),
  refreshBotHost: refreshes
}))
vi.mock('sonner', () => ({ toast: { error: toasts } }))

/** Calls that went on the wire: the transport runs `beforeSend` first, and a throw there sends nothing. */
const wire: unknown[] = []
/** Each call on the wire, answered by the test. */
let answers: PromiseWithResolvers<unknown>[] = []

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
const bot = { id: 'all-1', hostId: 'local', itemsSeen: 3, itemActivityMarks: {} } as Bot
const KEY = 'local\u0000all-1'

function listFromHost(watermark: boolean): void {
  publishBots([bot], {
    threadReplies: false,
    webhooks: undefined,
    itemsWatermark: {
      value: watermark,
      epoch: readBotHostEpoch('local') ?? 0,
      runtimeId: undefined
    }
  })
}

let stop: () => void = () => {}

beforeEach(() => {
  vi.useFakeTimers()
  wire.length = 0
  answers = []
  rpc.mockImplementation((_bot, _method, params, options?: CallOptions) => {
    options?.beforeSend?.()
    wire.push(params)
    const answer = Promise.withResolvers<unknown>()
    answers.push(answer)
    return answer.promise
  })
  listFromHost(true)
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  stop = startBotItemMarkHostSync()
})

afterEach(() => {
  stop()
  // A list read clears the host's watermark fact, which a later file sharing this worker would otherwise inherit.
  publishBots([], { threadReplies: false, webhooks: undefined })
  resetBotItemReadAllForTest()
  rpc.mockReset()
  refreshes.mockReset()
  toasts.mockReset()
  vi.useRealTimers()
})

const itemChanged = () =>
  new RuntimeRpcCallError({ id: 'r', ok: false, error: { code: 'item_changed', message: 'x' } })

it('reads the clicked rows as read until the host answers, then takes its cursor', async () => {
  const fallback = vi.fn()
  expect(readAllBotItems(bot, 9, { recompute: () => null, fallback })).toBe(true)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
  expect(isBotItemReadByReadAll(KEY, 'b', 10)).toBe(false)
  await vi.advanceTimersByTimeAsync(100)
  expect(wire).toEqual([
    {
      botId: 'all-1',
      readAll: { through: 'e9' },
      intent: { client: expect.any(String), seq: expect.any(Number) }
    }
  ])
  answers[0].resolve({ seenEventId: 'e9', marks: {} })
  await vi.advanceTimersByTimeAsync(0)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
  expect(fallback).not.toHaveBeenCalled()
  expect(toasts).not.toHaveBeenCalled()
})

it('sends nothing to a host that stopped keeping the watermark before the call went: the rows go the older way', async () => {
  const fallback = vi.fn()
  readAllBotItems(bot, 9, { recompute: () => null, fallback })
  listFromHost(false)
  await vi.advanceTimersByTimeAsync(100)
  expect(wire).toEqual([])
  expect(fallback).toHaveBeenCalledTimes(1)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
})

it('a call with no answer in 15 s is unconfirmed: one toast, a fresh read, and no retry', async () => {
  readAllBotItems(bot, 9, { recompute: () => 9, fallback: vi.fn() })
  await vi.advanceTimersByTimeAsync(100)
  await vi.advanceTimersByTimeAsync(BOT_ITEM_READ_ALL_TIMEOUT_MS)
  expect(toasts.mock.calls).toEqual([["Couldn't confirm Mark all read"]])
  expect(refreshes).toHaveBeenCalledWith('local')
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
  // Its late answer is not adopted, and nothing goes again.
  answers[0].resolve({ seenEventId: 'e9', marks: { a: { seen: 9 } } })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(wire).toHaveLength(1)
  expect(useAppStore.getState().botItemActivityMarks).toEqual({})
})

it('retries once through what the inbox holds now when items changed, then asks the user to try again', async () => {
  const recompute = vi.fn(() => 12)
  readAllBotItems(bot, 9, { recompute, fallback: vi.fn() })
  await vi.advanceTimersByTimeAsync(100)
  answers[0].reject(itemChanged())
  await vi.advanceTimersByTimeAsync(0)
  expect(wire).toHaveLength(2)
  expect(wire[1]).toMatchObject({ readAll: { through: 'e12' } })
  expect(isBotItemReadByReadAll(KEY, 'a', 12)).toBe(true)
  answers[1].reject(itemChanged())
  await vi.advanceTimersByTimeAsync(0)
  expect(wire).toHaveLength(2)
  expect(toasts.mock.calls).toEqual([['Items changed; try Mark all read again']])
  expect(isBotItemReadByReadAll(KEY, 'a', 12)).toBe(false)
})

it('does not retry over an Unread made after the click', async () => {
  readAllBotItems(bot, 9, { recompute: () => 12, fallback: vi.fn() })
  await vi.advanceTimersByTimeAsync(100)
  applyBotItemMarkEdits({ ['local\u0000all-1\u0000a']: { unread: 8 } })
  answers[0].reject(itemChanged())
  await vi.advanceTimersByTimeAsync(0)
  expect(wire).toHaveLength(1)
  expect(toasts.mock.calls).toEqual([['Items changed; try Mark all read again']])
})

it('ignores an answer that lands after the host went offline and back', async () => {
  readAllBotItems(bot, 9, { recompute: () => null, fallback: vi.fn() })
  await vi.advanceTimersByTimeAsync(100)
  // The host stops keeping the watermark meanwhile: the call is abandoned, its answer says nothing now.
  listFromHost(false)
  await vi.advanceTimersByTimeAsync(0)
  answers[0].resolve({ seenEventId: 'e9', marks: { a: { seen: 9 } } })
  await vi.advanceTimersByTimeAsync(0)
  expect(useAppStore.getState().botItemActivityMarks).toEqual({})
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
})

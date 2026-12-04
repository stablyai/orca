import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { INLINE_ACTION_CLASS_NAMES } from '@/components/ui/sonner'
import { useAppStore } from '@/store'
import type * as BotHosts from '@/lib/bot-hosts'
import { publishBots, readBotHostEpoch, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { advanceBotHostGeneration } from '@/lib/bot-host-link-read'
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
import { readAllBotItemEntries, type ItemEntry } from './activity-inbox-bot-item-reads'

type CallOptions = { beforeSend?: () => void; signal?: AbortSignal }

type BotHostsModule = typeof BotHosts

const rpc = vi.hoisted(() => vi.fn())
const refreshes = vi.hoisted(() => vi.fn())
vi.mock('@/lib/bot-hosts', async (original) => ({
  ...(await original<BotHostsModule>()),
  callBotRpc: rpc
}))
vi.mock('@/lib/bot-host-refresh', () => ({
  beginBotHostUpdate: () => () => Promise.resolve(),
  refreshBotHost: refreshes
}))
// The real toast store: a toast shown again under its id replaces itself there instead of stacking.
const toasts = vi.spyOn(toast, 'error')
const toastText = () => toasts.mock.calls.map(([message]) => message)
const shownWithTitle = (title: string) =>
  toast.getHistory().filter((shown) => 'title' in shown && shown.title === title)
const retry = vi.fn()

/** Calls that went on the wire: the transport runs `beforeSend` first, and a throw there sends nothing. */
const wire: unknown[] = []
/** Each call on the wire, answered by the test. */
let answers: PromiseWithResolvers<unknown>[] = []

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
const bot = { id: 'all-1', hostId: 'local', itemsSeen: 3, itemActivityMarks: {} } as Bot
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
const bot2 = { id: 'all-2', hostId: 'local', itemsSeen: 3, itemActivityMarks: {} } as Bot
const KEY = 'local\u0000all-1'

function listFromHost(watermark: boolean, runtimeId?: string): void {
  publishBots([bot, bot2], {
    threadReplies: false,
    webhooks: undefined,
    itemsWatermark: {
      value: watermark,
      epoch: readBotHostEpoch('local') ?? 0,
      runtimeId
    }
  })
}

function hostGoes(state: 'live' | 'offline'): void {
  setBotHostListing({ hosts: [{ hostId: 'local', state }], updateNeeded: [] })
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
  refreshes.mockResolvedValue(undefined)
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
  toasts.mockClear()
  retry.mockReset()
  vi.useRealTimers()
})

const itemChanged = () =>
  new RuntimeRpcCallError({ id: 'r', ok: false, error: { code: 'item_changed', message: 'x' } })

it('reads the clicked rows as read until the host answers, then takes its cursor', async () => {
  const fallback = vi.fn()
  expect(readAllBotItems(bot, 9, { recompute: () => null, fallback, retry })).toBe(true)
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
  readAllBotItems(bot, 9, { recompute: () => null, fallback, retry })
  listFromHost(false)
  await vi.advanceTimersByTimeAsync(100)
  expect(wire).toEqual([])
  expect(fallback).toHaveBeenCalledTimes(1)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
})

it('a call with no answer in 15 s is unconfirmed: one toast, rows read until a fresh read lands, no retry', async () => {
  const refreshed = Promise.withResolvers<void>()
  refreshes.mockReturnValue(refreshed.promise)
  readAllBotItems(bot, 9, { recompute: () => 9, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100)
  await vi.advanceTimersByTimeAsync(BOT_ITEM_READ_ALL_TIMEOUT_MS)
  expect(toastText()).toEqual(["Couldn't confirm mark all read"])
  // Whether it applied is unknown, so there is nothing to try again.
  expect(toasts.mock.calls[0][1]).not.toHaveProperty('action')
  expect(refreshes).toHaveBeenCalledWith('local')
  // The rows stay read while the host's list is on its way, rather than flicking unread and back.
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
  refreshed.resolve()
  await vi.advanceTimersByTimeAsync(0)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
  // Its late answer is not adopted, and nothing goes again.
  answers[0].resolve({ seenEventId: 'e9', marks: { a: { seen: 9 } } })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(wire).toHaveLength(1)
  expect(useAppStore.getState().botItemActivityMarks).toEqual({})
})

it('a host read that fails still ends the held rows', async () => {
  refreshes.mockRejectedValue(new Error('offline'))
  readAllBotItems(bot, 9, { recompute: () => 9, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100 + BOT_ITEM_READ_ALL_TIMEOUT_MS)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
})

it('one click timing out on two bots shows one toast', async () => {
  readAllBotItems(bot, 9, { recompute: () => 9, fallback: vi.fn(), retry })
  readAllBotItems(bot2, 7, { recompute: () => 7, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100)
  expect(wire).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(BOT_ITEM_READ_ALL_TIMEOUT_MS)
  expect(toasts).toHaveBeenCalledTimes(2)
  expect(shownWithTitle("Couldn't confirm mark all read")).toHaveLength(1)
})

it('a refused click on two bots offers Try again once, and it runs Mark all read again', async () => {
  const row = (owner: Bot, uid: string, at: number) =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Mark all read reads only these row fields.
    ({
      bot: owner,
      item: { uid, othersLastEventId: `e${at}` },
      todo: false,
      gone: false
    }) as unknown as ItemEntry
  readAllBotItemEntries([row(bot, 'a', 9), row(bot2, 'b', 7)], new Map(), () => null, retry)
  await vi.advanceTimersByTimeAsync(100)
  const refused = new RuntimeRpcCallError({
    id: 'r',
    ok: false,
    error: { code: 'internal', message: 'x' }
  })
  answers[0].reject(refused)
  answers[1].reject(refused)
  await vi.advanceTimersByTimeAsync(0)
  expect(toastText()).toEqual(["Couldn't mark all read", "Couldn't mark all read"])
  const shown = shownWithTitle("Couldn't mark all read")
  expect(shown).toHaveLength(1)
  const action = 'action' in shown[0] ? shown[0].action : undefined
  expect(action).toMatchObject({ label: 'Try again' })
  // Beside the copy, as a short outcome's action sits, not wrapped onto a second row.
  expect(shown[0]).toMatchObject({ classNames: INLINE_ACTION_CLASS_NAMES })
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sonner passes the click event; this action reads none of it.
  ;(action as { onClick: (event: unknown) => void }).onClick({})
  expect(retry).toHaveBeenCalledTimes(1)
})

it('retries once through what the inbox holds now when items changed, then asks the user to try again', async () => {
  const recompute = vi.fn(() => 12)
  readAllBotItems(bot, 9, { recompute, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100)
  answers[0].reject(itemChanged())
  await vi.advanceTimersByTimeAsync(0)
  expect(wire).toHaveLength(2)
  expect(wire[1]).toMatchObject({ readAll: { through: 'e12' } })
  expect(isBotItemReadByReadAll(KEY, 'a', 12)).toBe(true)
  answers[1].reject(itemChanged())
  await vi.advanceTimersByTimeAsync(0)
  expect(wire).toHaveLength(2)
  expect(toastText()).toEqual(['Items changed'])
  expect(toasts.mock.calls[0][1]).toMatchObject({ action: { label: 'Try again' } })
  expect(isBotItemReadByReadAll(KEY, 'a', 12)).toBe(false)
})

it('does not retry over an Unread made after the click', async () => {
  readAllBotItems(bot, 9, { recompute: () => 12, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100)
  applyBotItemMarkEdits({ ['local\u0000all-1\u0000a']: { unread: 8 } })
  answers[0].reject(itemChanged())
  await vi.advanceTimersByTimeAsync(0)
  expect(wire).toHaveLength(1)
  expect(toastText()).toEqual(['Items changed'])
})

it('ignores an answer that lands after the host went offline and back', async () => {
  readAllBotItems(bot, 9, { recompute: () => null, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100)
  // The host stops keeping the watermark meanwhile: the call is abandoned, its answer says nothing now.
  listFromHost(false)
  await vi.advanceTimersByTimeAsync(0)
  answers[0].resolve({ seenEventId: 'e9', marks: { a: { seen: 9 } } })
  await vi.advanceTimersByTimeAsync(0)
  expect(useAppStore.getState().botItemActivityMarks).toEqual({})
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
})

it.each([
  [
    'went offline and back',
    () => {
      hostGoes('offline')
      hostGoes('live')
      listFromHost(true)
    }
  ],
  ['reconnected', () => advanceBotHostGeneration('local')],
  ['restarted as a new runtime', () => listFromHost(true, 'runtime-2')]
])('adopts nothing from an answer that lands after the host %s', async (_label, change) => {
  readAllBotItems(bot, 9, { recompute: () => null, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100)
  expect(wire).toHaveLength(1)
  change()
  await vi.advanceTimersByTimeAsync(0)
  answers[0].resolve({ seenEventId: 'e9', marks: { a: { seen: 9 } } })
  await vi.advanceTimersByTimeAsync(0)
  expect(useAppStore.getState().botItemActivityMarks).toEqual({})
  expect(refreshes).toHaveBeenCalledWith('local')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(wire).toHaveLength(1)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
})

it('a list from a new runtime behind the host ends the call at once, before any answer', async () => {
  readAllBotItems(bot, 9, { recompute: () => null, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100)
  listFromHost(true, 'runtime-2')
  await vi.advanceTimersByTimeAsync(0)
  expect(refreshes).toHaveBeenCalledWith('local')
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
})

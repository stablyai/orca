import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { publishBots, readBotHostEpoch, setBotHostListing } from '@/lib/bot-catalog-snapshot'
import { advanceBotHostGeneration } from '@/lib/bot-host-link-read'
import { beginBotHostUpdate, refreshBotHost } from '@/lib/bot-host-refresh'
import { startBotItemMarkHostSync } from '@/lib/bot-item-mark-host-sync'
import { applyBotItemMarkEdits } from '@/lib/bot-item-marks-for-bot'
import { resetBotItemsSeenForTest } from '@/lib/bot-items-seen'
import type * as RuntimeRpcCall from '@/runtime/rpc/calls/runtime-rpc-call'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import type { Bot } from '../../../../../shared/bot-types'
import { isBotItemReadByReadAll, subscribeBotItemReadAll } from '@/lib/bot-item-read-all-overlay'
import {
  BOT_ITEM_READ_ALL_HOLD_MS,
  BOT_ITEM_READ_ALL_TIMEOUT_MS,
  readAllBotItems,
  resetBotItemReadAllForTest
} from './activity-inbox-read-all'
import { readAllBotItemEntries, type ItemEntry } from './activity-inbox-bot-item-reads'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { botItemLiveDot } from '../../bots/items/bot-item-live-dot'
import { hasActivityInboxBotAttention } from './activity-inbox'
import { listedUnreadOf } from './activity-inbox-listed-unread'
import type { BotItemsNeedingYou } from './ActivityInboxBotRows'

type CallOptions = { beforeSend?: () => void; signal?: AbortSignal }

// The host's end of every call: its bot list reads go through the real refresh and its update holds, and answer
// only when the test says, as this computer's own host may never.
const rpc = vi.hoisted(() => vi.fn())
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<typeof RuntimeRpcCall>()),
  callRuntimeRpc: rpc
}))
const UNCONFIRMED = 'activity-inbox-mark-all-read-unconfirmed'
const FAILED = 'activity-inbox-mark-all-read-failed'
// The real toast store: a toast shown again under its id replaces itself there instead of stacking.
const toasts = vi.spyOn(toast, 'error')
const shownIds = () => toast.getHistory().map((shown) => shown.id)
const retry = vi.fn()

/** Calls that went on the wire, list reads aside: the transport runs `beforeSend` first, and a throw there sends
 *  nothing. */
const wire: unknown[] = []
/** Each call on the wire, answered by the test. */
let answers: PromiseWithResolvers<unknown>[] = []
/** Each bot list read out, answered by the test. */
let lists: PromiseWithResolvers<unknown>[] = []

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
const bot = { id: 'all-1', hostId: 'local', itemsSeen: 3, itemActivityMarks: {} } as Bot
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and sync only read these bot fields.
const bot2 = { id: 'all-2', hostId: 'local', itemsSeen: 3, itemActivityMarks: {} } as Bot
const KEY = 'local\u0000all-1'
/** What the host's list says now: the call never applied. */
let listAnswer: Record<string, unknown> = {}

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

/** The host answers every list read out, as its list stands; a read queued behind one goes out after it. */
async function hostLists(): Promise<void> {
  for (const read of lists.splice(0)) {
    read.resolve(listAnswer)
  }
  await vi.advanceTimersByTimeAsync(0)
}

let stop: () => void = () => {}

beforeEach(() => {
  vi.useFakeTimers()
  wire.length = 0
  answers = []
  lists = []
  listAnswer = { bots: [bot, bot2], itemsWatermark: true }
  rpc.mockImplementation((_target, method: string, params, options?: CallOptions) => {
    const answer = Promise.withResolvers<unknown>()
    if (method === 'bots.list') {
      lists.push(answer)
      return answer.promise
    }
    options?.beforeSend?.()
    wire.push(params)
    answers.push(answer)
    return answer.promise
  })
  listFromHost(true)
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  stop = startBotItemMarkHostSync()
})

afterEach(async () => {
  stop()
  // Every call out ends with the stop, and its update's end reads the host: answered here, so no read or update
  // outlives the test into the next one's host.
  await vi.advanceTimersByTimeAsync(0)
  for (let round = 0; round < 3; round += 1) {
    await hostLists()
  }
  // A list read clears the host's watermark fact, which a later file sharing this worker would otherwise inherit.
  publishBots([], { threadReplies: false, webhooks: undefined })
  resetBotItemReadAllForTest()
  rpc.mockReset()
  toasts.mockClear()
  // Sonner keeps every toast in one module-wide list with no reset; emptied in place so the next test starts bare.
  toast.getHistory().splice(0)
  retry.mockReset()
  vi.useRealTimers()
})

/** The one toast shown under `id`: its Try again, clicked as sonner would. */
function clickTryAgain(id: string): void {
  const shown = toast.getHistory().filter((entry) => entry.id === id)
  expect(shown).toHaveLength(1)
  const action = 'action' in shown[0] ? shown[0].action : undefined
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sonner passes the click event; this action reads none of it.
  ;(action as { onClick: (event: unknown) => void }).onClick({})
}

const itemChanged = () =>
  new RuntimeRpcCallError({ id: 'r', ok: false, error: { code: 'item_changed', message: 'x' } })
const refused = () =>
  new RuntimeRpcCallError({ id: 'r', ok: false, error: { code: 'internal', message: 'x' } })

/** Another edit of the host, out until the returned end; ended with the test if the test didn't, so a failing test
 *  never leaves the host's reads set aside for the next. */
function otherUpdate(): () => Promise<void> {
  const end = beginBotHostUpdate('local')
  let ended = false
  const endOnce = (): Promise<void> => {
    if (ended) {
      return Promise.resolve()
    }
    ended = true
    return end()
  }
  onTestFinished(() => endOnce())
  return endOnce
}

/** Mark all read on `bot` through event 9, timed out on the wire: the call is unconfirmed. */
async function timeOut(): Promise<void> {
  readAllBotItems(bot, 9, { recompute: () => 9, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100 + BOT_ITEM_READ_ALL_TIMEOUT_MS)
  expect(wire).toHaveLength(1)
}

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

it('a call with no answer in 15 s is unconfirmed: one toast with Try again, rows read until its host read lands', async () => {
  await timeOut()
  expect(shownIds()).toEqual([UNCONFIRMED])
  clickTryAgain(UNCONFIRMED)
  expect(retry).toHaveBeenCalledTimes(1)
  // The call's update ended with a read of its host; the rows stay read while it is on its way, rather than
  // flicking unread and back.
  expect(lists).toHaveLength(1)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
  await hostLists()
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
  // Its late answer is not adopted, and nothing goes again by itself.
  answers[0].resolve({ seenEventId: 'e9', marks: { a: { seen: 9 } } })
  await vi.advanceTimersByTimeAsync(60_000)
  expect(wire).toHaveLength(1)
  expect(useAppStore.getState().botItemActivityMarks).toEqual({})
})

it('a host read that fails still ends the held rows', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await timeOut()
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
  lists.splice(0).forEach((read) => read.reject(new Error('offline')))
  await vi.advanceTimersByTimeAsync(0)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
  vi.mocked(console.error).mockRestore()
})

it("held rows wait for the read after the host's last update ends: one read while another is out ends nothing", async () => {
  // Another edit of the host is still out when the call times out: its list says nothing of the call yet.
  const endOther = otherUpdate()
  await timeOut()
  expect(lists).toHaveLength(0)
  // A notice reads the host meanwhile: the answer is set aside, so the rows stay read.
  void refreshBotHost('local')
  await hostLists()
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
  // The last update's end reads the host; that read publishes, and the rows go with it.
  void endOther()
  await vi.advanceTimersByTimeAsync(0)
  expect(lists).toHaveLength(1)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
  await hostLists()
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
  expect(wire).toHaveLength(1)
})

it("a host read that fails while another update is out ends nothing: the read after the last update's end does", async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const endOther = otherUpdate()
  await timeOut()
  // A notice reads the host while the other update is out, and the read fails: it says nothing of the call.
  void refreshBotHost('local')
  lists.splice(0).forEach((read) => read.reject(new Error('offline')))
  await vi.advanceTimersByTimeAsync(0)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
  void endOther()
  await vi.advanceTimersByTimeAsync(0)
  expect(lists).toHaveLength(1)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
  await hostLists()
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
  expect(wire).toHaveLength(1)
  vi.mocked(console.error).mockRestore()
})

it("an older click's hold running out leaves a newer click's rows read", async () => {
  await timeOut()
  // Clicked again while the first is held: the newer call is on its way, and never answers either.
  readAllBotItems(bot, 9, { recompute: () => 9, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100)
  expect(wire).toHaveLength(2)
  // The first hold's deadline passes; the newer click's rows stay read.
  await vi.advanceTimersByTimeAsync(BOT_ITEM_READ_ALL_HOLD_MS - 100)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
})

it('the sync stopping lets go of every Mark all read it queued, sent or not, in one change', async () => {
  await timeOut()
  // Queued behind the send debounce: never sent.
  readAllBotItems(bot2, 7, { recompute: () => 7, fallback: vi.fn(), retry })
  expect(isBotItemReadByReadAll('local\u0000all-2', 'b', 7)).toBe(true)
  const changes = vi.fn()
  subscribeBotItemReadAll(changes)
  stop()
  stop = () => {}
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
  expect(isBotItemReadByReadAll('local\u0000all-2', 'b', 7)).toBe(false)
  expect(changes).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(wire).toHaveLength(1)
})

it('a host read that never answers lets the held rows go after the hold, and sends nothing again', async () => {
  await timeOut()
  expect(lists).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(BOT_ITEM_READ_ALL_HOLD_MS - 1)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
  await vi.advanceTimersByTimeAsync(1)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(wire).toHaveLength(1)
  expect(lists).toHaveLength(1)
})

it.each([
  ['its host goes offline', () => hostGoes('offline')],
  ['its host is removed', () => setBotHostListing({ hosts: [], updateNeeded: [] })],
  ['the bot is deleted', () => publishBots([bot2], { threadReplies: false, webhooks: undefined })],
  [
    'the sync stops',
    () => {
      stop()
      stop = () => {}
    }
  ]
])('held rows end at once when %s', async (_label, change) => {
  await timeOut()
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
  change()
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
  hostGoes('live')
  await vi.advanceTimersByTimeAsync(BOT_ITEM_READ_ALL_HOLD_MS)
  expect(wire).toHaveLength(1)
})

it('one click timing out on two bots shows one toast', async () => {
  readAllBotItems(bot, 9, { recompute: () => 9, fallback: vi.fn(), retry })
  readAllBotItems(bot2, 7, { recompute: () => 7, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100)
  expect(wire).toHaveLength(2)
  await vi.advanceTimersByTimeAsync(BOT_ITEM_READ_ALL_TIMEOUT_MS)
  expect(toasts).toHaveBeenCalledTimes(2)
  expect(shownIds()).toEqual([UNCONFIRMED])
  clickTryAgain(UNCONFIRMED)
  expect(retry).toHaveBeenCalledTimes(1)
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
  answers[0].reject(refused())
  answers[1].reject(refused())
  await vi.advanceTimersByTimeAsync(0)
  expect(toasts).toHaveBeenCalledTimes(2)
  expect(shownIds()).toEqual([FAILED])
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
  clickTryAgain(FAILED)
  expect(retry).toHaveBeenCalledTimes(1)
})

it('retries once through what the inbox holds now when items changed, then offers Try again', async () => {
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
  // The same failure a refusal shows: the user tries again either way.
  expect(shownIds()).toEqual([FAILED])
  expect(isBotItemReadByReadAll(KEY, 'a', 12)).toBe(false)
  clickTryAgain(FAILED)
  expect(retry).toHaveBeenCalledTimes(1)
})

it('one bot whose items changed and one refused show one toast', async () => {
  readAllBotItems(bot, 9, { recompute: () => 9, fallback: vi.fn(), retry })
  readAllBotItems(bot2, 7, { recompute: () => 7, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100)
  answers[0].reject(itemChanged())
  answers[1].reject(refused())
  await vi.advanceTimersByTimeAsync(0)
  answers[2].reject(itemChanged())
  await vi.advanceTimersByTimeAsync(0)
  expect(toasts).toHaveBeenCalledTimes(2)
  expect(shownIds()).toEqual([FAILED])
})

it('does not retry over an Unread made after the click', async () => {
  readAllBotItems(bot, 9, { recompute: () => 12, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100)
  applyBotItemMarkEdits({ ['local\u0000all-1\u0000a']: { unread: 8 } })
  answers[0].reject(itemChanged())
  await vi.advanceTimersByTimeAsync(0)
  expect(wire).toHaveLength(1)
  expect(shownIds()).toEqual([FAILED])
})

it('adopts nothing from an answer that lands after the host stopped keeping the watermark', async () => {
  readAllBotItems(bot, 9, { recompute: () => null, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100)
  // The call is abandoned: its answer says nothing now.
  listFromHost(false)
  await vi.advanceTimersByTimeAsync(0)
  answers[0].resolve({ seenEventId: 'e9', marks: { a: { seen: 9 } } })
  await vi.advanceTimersByTimeAsync(0)
  expect(useAppStore.getState().botItemActivityMarks).toEqual({})
  // Whether it applied is the host's next list's to say: the rows stay read until it lands.
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
  await hostLists()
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
  // The call's update ends with a read of the host as it is now.
  expect(lists).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(wire).toHaveLength(1)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
})

it('a list from a new runtime behind the host ends the call at once, before any answer', async () => {
  readAllBotItems(bot, 9, { recompute: () => null, fallback: vi.fn(), retry })
  await vi.advanceTimersByTimeAsync(100)
  listFromHost(true, 'runtime-2')
  await vi.advanceTimersByTimeAsync(0)
  // The call's update ended, reading the host; the rows stay read until that read lands.
  expect(lists).toHaveLength(1)
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(true)
  await hostLists()
  expect(isBotItemReadByReadAll(KEY, 'a', 9)).toBe(false)
  expect(wire).toHaveLength(1)
})

describe('the rail dot and Home live dots follow the rows', () => {
  // #3 is new to you (someone else moved it after the bot's cursor) and marked Unread by hand: each of the dot's
  // two ways in, and Home's live dot, light for it.
  const marked: Bot = { ...bot, itemActivityMarks: { c: { seen: 9, unread: 9 } } }
  const third = { uid: 'c', othersLastEventId: 'e9' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the answer reads only these fields.
  const counted = [third] as BotItem[]
  const list: BotItemsNeedingYou = {
    items: counted,
    open: counted,
    seen: 3,
    landed: true,
    current: true,
    source: null,
    openSetMarkSeq: null
  }
  const lit = () => ({
    news: hasActivityInboxBotAttention(true),
    markedUnread: listedUnreadOf(list, marked, {}),
    home: botItemLiveDot(marked, null)?.(third)
  })
  const allLit = { news: true, markedUnread: true, home: true }
  const allOut = { news: false, markedUnread: false, home: false }
  const needsYou = { needsYou: { 'all-1': 1 }, needsYouOthersLast: { 'all-1': 9 } }

  beforeEach(() => {
    // An earlier test's adopted reply moved this window's own cursor for the bot past #3.
    resetBotItemsSeenForTest()
    // The host's marks are adopted into the store, which persists them through the preload.
    vi.stubGlobal('window', { api: { ui: { set: () => Promise.resolve() } } })
    listAnswer = { bots: [marked, bot2], itemsWatermark: true, ...needsYou }
    publishBots([marked, bot2], {
      threadReplies: false,
      webhooks: undefined,
      ...needsYou,
      itemsWatermark: { value: true, epoch: readBotHostEpoch('local') ?? 0, runtimeId: undefined }
    })
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('go out with the rows while Mark all read is on its way, and come back when the host refuses it', async () => {
    expect(lit()).toEqual(allLit)
    readAllBotItems(marked, 9, { recompute: () => 9, fallback: vi.fn(), retry })
    expect(lit()).toEqual(allOut)
    await vi.advanceTimersByTimeAsync(100)
    expect(lit()).toEqual(allOut)
    answers[0].reject(refused())
    await vi.advanceTimersByTimeAsync(0)
    expect(lit()).toEqual(allLit)
  })

  it('stay out through an unconfirmed call until its host read lands, then come back with the rows', async () => {
    readAllBotItems(marked, 9, { recompute: () => 9, fallback: vi.fn(), retry })
    await vi.advanceTimersByTimeAsync(100 + BOT_ITEM_READ_ALL_TIMEOUT_MS)
    expect(shownIds()).toEqual([UNCONFIRMED])
    expect(lit()).toEqual(allOut)
    expect(isBotItemReadByReadAll(KEY, 'c', 9)).toBe(true)
    await hostLists()
    expect(isBotItemReadByReadAll(KEY, 'c', 9)).toBe(false)
    expect(lit()).toEqual(allLit)
  })

  it('an event after the click still lights the dot', () => {
    readAllBotItems(marked, 8, { recompute: () => 8, fallback: vi.fn(), retry })
    expect(lit()).toEqual(allLit)
  })
})

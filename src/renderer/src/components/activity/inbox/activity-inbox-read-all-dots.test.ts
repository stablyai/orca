// @vitest-environment happy-dom

// While a Mark all read is on its way, the rail's dot and Home's live dots read it as Activity's rows do: each
// hook hears the overlay start and end, so all three go out together and come back together.
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publishBots, readBotHostEpoch } from '@/lib/bot-catalog-snapshot'
import {
  clearBotItemReadAllProvisional,
  resetBotItemReadAllOverlayForTest,
  setBotItemReadAllProvisional
} from '@/lib/bot-item-read-all-overlay'
import { resetBotItemsSeenForTest } from '@/lib/bot-items-seen'
import { startBotItemMarkHostSync } from '@/lib/bot-item-mark-host-sync'
import { resetBotItemMarksForBotForTest } from '@/lib/bot-item-marks-for-bot'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { useBotItemLiveDot } from '../../bots/items/bot-item-live-dot'
import type { BotItemsNeedingYou } from './ActivityInboxBotRows'
import type { BotItemsByBot } from './activity-inbox-bot-item-reads'
import {
  readListedUnread,
  resetListedUnreadForTest,
  useListedUnreadAnswers
} from './activity-inbox-listed-unread'
import { useActivityInboxAttention } from './use-activity-inbox-dot'

const KEY = 'local\u0000dots-1'
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the catalog and the dots read only these fields.
const bot = {
  id: 'dots-1',
  hostId: 'local',
  itemsSeen: 3,
  itemActivityMarks: { c: { seen: 9, unread: 9 } }
} as unknown as Bot
// #3: new to you (someone else moved it after the cursor) and marked Unread by hand.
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
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the readers read only `get` of the bot's entry.
const itemsByBot = new Map([[KEY, list]]) as unknown as BotItemsByBot
const botsByKey = new Map([[KEY, bot]])
const token = Symbol('readAll')
let stop: () => void = () => {}

beforeEach(() => {
  resetBotItemsSeenForTest()
  // The host's marks are adopted into the store, which persists them through the preload.
  vi.stubGlobal('api', { ui: { set: () => Promise.resolve() } })
  useAppStore.setState({ botItemActivityMarks: {}, persistedUIReady: true })
  stop = startBotItemMarkHostSync()
  publishBots([bot], {
    threadReplies: false,
    webhooks: undefined,
    needsYou: { 'dots-1': 1 },
    needsYouOthersLast: { 'dots-1': 9 },
    itemsWatermark: { value: true, epoch: readBotHostEpoch('local') ?? 0, runtimeId: undefined }
  })
})

afterEach(() => {
  cleanup()
  stop()
  // A list read clears the host's watermark fact, which a later file sharing this worker would otherwise inherit.
  publishBots([], { threadReplies: false, webhooks: undefined })
  resetBotItemReadAllOverlayForTest()
  resetListedUnreadForTest()
  resetBotItemMarksForBotForTest()
  vi.unstubAllGlobals()
})

const start = () => act(() => setBotItemReadAllProvisional(KEY, token, 9, 0))
const end = () => act(() => clearBotItemReadAllProvisional(KEY, token))

it("the rail's dot goes out while Mark all read is on its way, and comes back when it ends", () => {
  // With a reader of the bot's list beside it, as the open inbox or the rail's pruner is: its answer for the
  // hand-marked Unread is the dot's other way in.
  const view = renderHook(() => {
    useListedUnreadAnswers(itemsByBot, botsByKey)
    return useActivityInboxAttention()
  })
  expect(view.result.current.bots).toBe(true)
  start()
  expect(view.result.current.bots).toBe(false)
  end()
  expect(view.result.current.bots).toBe(true)
})

it("the rail's dot hears Mark all read itself when no reader's answer moves", () => {
  // News alone: nothing marked Unread by hand, so the reader's answer stays no throughout and wakes nothing.
  const plain = { ...bot, itemActivityMarks: {} }
  publishBots([plain], {
    threadReplies: false,
    webhooks: undefined,
    needsYou: { 'dots-1': 1 },
    needsYouOthersLast: { 'dots-1': 9 },
    itemsWatermark: { value: true, epoch: readBotHostEpoch('local') ?? 0, runtimeId: undefined }
  })
  renderHook(() => useListedUnreadAnswers(itemsByBot, new Map([[KEY, plain]])))
  const view = renderHook(() => useActivityInboxAttention())
  expect(view.result.current.bots).toBe(true)
  start()
  expect(view.result.current.bots).toBe(false)
  end()
  expect(view.result.current.bots).toBe(true)
})

it("a reader's Unread answer for the dot follows Mark all read", () => {
  renderHook(() => useListedUnreadAnswers(itemsByBot, botsByKey))
  expect(readListedUnread(KEY)).toBe(true)
  start()
  expect(readListedUnread(KEY)).toBe(false)
  end()
  expect(readListedUnread(KEY)).toBe(true)
})

it("Home's live dot goes out with the rows and comes back with them", () => {
  const view = renderHook(() => useBotItemLiveDot(bot, null))
  const before = view.result.current
  expect(before?.(third)).toBe(true)
  start()
  // A new dot, so Home's rows, kept while their dot is the same, read it again.
  const during = view.result.current
  expect(during).not.toBe(before)
  expect(during?.(third)).toBe(false)
  end()
  expect(view.result.current).not.toBe(during)
  expect(view.result.current?.(third)).toBe(true)
})

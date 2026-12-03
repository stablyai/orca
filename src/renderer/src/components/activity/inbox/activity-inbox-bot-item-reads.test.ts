import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { BotItemActivityMark } from '../../../../../shared/bots/bot-item-activity-marks'
import type { BotItemsNeedingYou } from './ActivityInboxBotRows'

const store = vi.hoisted((): { applied: Record<string, unknown>[] } => ({ applied: [] }))

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      applyBotItemActivityMarks: (patch: Record<string, unknown>) => store.applied.push(patch)
    })
  }
}))
vi.mock('@/lib/bot-items-seen', () => ({
  markBotItemsSeen: vi.fn(),
  readBotItemsSeen: () => 0
}))
vi.mock('./activity-inbox', () => ({ isBotDroppedByLiveHost: () => false }))

const { pruneBotItemMarks, withBotItemsNeedingYou } =
  await import('./activity-inbox-bot-item-reads')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the prune reads only the bot's ref.
const bot = { id: 'b1', hostId: 'local' } as Bot
const botKey = 'local\u0000b1'
const listedKey = 'local\u0000b1\u0000listed'
// Marked on another device after this window's list was read: the list doesn't hold it yet.
const newerKey = 'local\u0000b1\u0000newer'

function item(uid: string, at: number): BotItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the prune reads only these fields.
  return { uid, othersLastEventId: `e${at}`, lastEventId: `e${at}` } as BotItem
}

function state(overrides: Partial<BotItemsNeedingYou> = {}): BotItemsNeedingYou {
  const listed = [item('listed', 5)]
  return {
    items: listed,
    open: listed,
    seen: 0,
    landed: true,
    current: true,
    knownUpTo: 5,
    ...overrides
  }
}

const marks: Record<string, BotItemActivityMark> = {
  [listedKey]: { seen: 5, cleared: 5 },
  [newerKey]: { unread: 8 }
}

beforeEach(() => {
  store.applied = []
})

describe('withBotItemsNeedingYou', () => {
  it('takes a report whose list turned behind, so the prune stops trusting it', () => {
    const settled = state()
    const before = withBotItemsNeedingYou(new Map(), botKey, settled)
    // A re-read started (or the last one failed): same list, no longer current.
    const behind = withBotItemsNeedingYou(before, botKey, { ...settled, current: false })
    expect(behind).not.toBe(before)
    expect(behind.get(botKey)?.current).toBe(false)
    // An unchanged report keeps the map.
    expect(withBotItemsNeedingYou(behind, botKey, { ...settled, current: false })).toBe(behind)
  })
})

describe('pruneBotItemMarks', () => {
  const counted = new Map([[botKey, bot]])

  it('leaves every mark alone while the list is behind or its re-read failed', () => {
    pruneBotItemMarks(new Map([[botKey, state({ current: false })]]), counted, marks, true)
    expect(store.applied).toEqual([])
  })

  it("keeps another device's mark on an item newer than the list, even from a current list", () => {
    pruneBotItemMarks(new Map([[botKey, state()]]), counted, marks, true)
    expect(store.applied).toEqual([])
  })

  it('drops the mark once a list that knows its event lacks the item', () => {
    pruneBotItemMarks(new Map([[botKey, state({ knownUpTo: 8 })]]), counted, marks, true)
    expect(store.applied).toEqual([{ [newerKey]: null }])
  })
})

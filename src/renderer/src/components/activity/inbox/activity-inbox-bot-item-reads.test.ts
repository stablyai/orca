import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { BotItemActivityMark } from '../../../../../shared/bots/bot-item-activity-marks'
import type { BotItemsRead } from '@/components/bots/items/use-bot-items'
import type { BotItemsNeedingYou } from './ActivityInboxBotRows'

const fake = vi.hoisted(
  (): {
    applied: Record<string, unknown>[]
    queued: { marks: Record<string, BotItemActivityMark>; token: number }[]
    hostTakes: boolean
    canPrune: boolean
    liveCurrent: boolean
    seenSent: string[]
    botSeen: number
    touched: Record<string, number>
  } => ({
    applied: [],
    queued: [],
    hostTakes: true,
    canPrune: true,
    liveCurrent: true,
    seenSent: [],
    botSeen: 0,
    touched: {}
  })
)

vi.mock('@/store', () => ({
  useAppStore: {
    getState: () => ({
      botItemActivityMarks: {},
      applyBotItemActivityMarks: (patch: Record<string, unknown>) => fake.applied.push(patch)
    })
  }
}))
vi.mock('@/lib/bot-items-seen', () => ({
  markBotItemsSeen: (_bot: unknown, upTo: string) => fake.seenSent.push(upTo),
  readBotItemsSeen: () => fake.botSeen
}))
vi.mock('@/lib/bot-item-mark-host-sync', () => ({
  queueBotItemMarkPrunes: (
    _bot: unknown,
    marks: Record<string, BotItemActivityMark>,
    token: number
  ) => {
    fake.queued.push({ marks, token })
    return fake.hostTakes
  },
  readBotItemMarkTouchedSeq: (key: string) => fake.touched[key] ?? 0
}))
vi.mock('@/components/bots/bot-host-capability', () => ({ botHostTakes: () => fake.canPrune }))
vi.mock('@/components/bots/items/use-bot-items', () => ({
  isBotItemsReadCurrent: () => fake.liveCurrent
}))
vi.mock('./activity-inbox', () => ({ isBotDroppedByLiveHost: () => false }))

const { advanceBotItemCursors, pruneBotItemMarks, withBotItemsNeedingYou, withProvenAbsence } =
  await import('./activity-inbox-bot-item-reads')

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these helpers read only the bot's ref and marks field.
const syncedBot = { id: 'b1', hostId: 'local', itemActivityMarks: {} } as Bot
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above; an older host keeps no marks.
const localBot = { id: 'b1', hostId: 'local' } as Bot
const botKey = 'local\u0000b1'
const listedKey = 'local\u0000b1\u0000listed'
// Marked (on another device, or here before it was answered) and absent from this window's list.
const missingKey = 'local\u0000b1\u0000missing'

function item(uid: string, at: number): BotItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these helpers read only these fields.
  return { uid, othersLastEventId: `e${at}`, lastEventId: `e${at}` } as BotItem
}

function state(overrides: Partial<BotItemsNeedingYou> = {}): BotItemsNeedingYou {
  // A named refresh read only `listed` (now at e12); `missing` (at e10) is unchanged and was never in this list.
  const listed = [item('listed', 12)]
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only its identity is compared.
  const source = { items: listed } as unknown as BotItemsRead
  return {
    items: listed,
    open: listed,
    seen: 0,
    landed: true,
    current: true,
    source,
    // Read whole in one host call after every mark here last changed.
    openSetMarkSeq: 5,
    ...overrides
  }
}

const marks: Record<string, BotItemActivityMark> = {
  [listedKey]: { seen: 12, unread: 9 },
  [missingKey]: { unread: 10 }
}

beforeEach(() => {
  fake.applied = []
  fake.queued = []
  fake.hostTakes = true
  fake.canPrune = true
  fake.liveCurrent = true
  fake.seenSent = []
  fake.botSeen = 0
  fake.touched = {}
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
  const counted = (bot: Bot) => new Map([[botKey, bot]])

  it('does nothing from a list that is behind, failed, or newer in the store than its report', () => {
    pruneBotItemMarks(
      new Map([[botKey, state({ current: false })]]),
      counted(syncedBot),
      marks,
      true
    )
    fake.liveCurrent = false
    pruneBotItemMarks(new Map([[botKey, state()]]), counted(syncedBot), marks, true)
    expect(fake.applied).toEqual([])
    expect(fake.queued).toEqual([])
  })

  it("asks the host to prune rather than deleting a mark it can't see the item of", () => {
    const report = state()
    pruneBotItemMarks(new Map([[botKey, report]]), counted(syncedBot), marks, true)
    pruneBotItemMarks(new Map([[botKey, report]]), counted(syncedBot), marks, true)
    expect(fake.applied).toEqual([])
    // Missing from a named refresh, or with a passed unread: the host checks its own items for both. One token per
    // list read, however often it prunes.
    const asked = { marks: { [missingKey]: { unread: 10 }, [listedKey]: { seen: 12, unread: 9 } } }
    expect(fake.queued).toEqual([
      { ...asked, token: expect.any(Number) },
      { ...asked, token: fake.queued[0]?.token }
    ])
    pruneBotItemMarks(new Map([[botKey, state()]]), counted(syncedBot), marks, true)
    expect(fake.queued[2]?.token).not.toBe(fake.queued[0]?.token)
  })

  it("leaves a host's marks alone when it can't check prune asks", () => {
    fake.canPrune = false
    pruneBotItemMarks(new Map([[botKey, state()]]), counted(syncedBot), marks, true)
    expect(fake.queued).toEqual([])
    expect(fake.applied).toEqual([])
  })

  it('applies the cleanups here only for a host that keeps no marks', () => {
    pruneBotItemMarks(new Map([[botKey, state()]]), counted(localBot), marks, true)
    expect(fake.queued).toEqual([])
    expect(fake.applied).toEqual([{ [missingKey]: null, [listedKey]: { seen: 12 } }])
    fake.applied = []
    fake.hostTakes = false
    pruneBotItemMarks(new Map([[botKey, state()]]), counted(syncedBot), marks, true)
    expect(fake.applied).toEqual([{ [missingKey]: null, [listedKey]: { seen: 12 } }])
  })

  it("never asks a host to drop a read its cursor covers: another device's visit may hold an older cursor", () => {
    fake.botSeen = 12
    const covered = { [listedKey]: { seen: 12 } }
    const report = new Map([[botKey, state({ seen: 12 })]])
    pruneBotItemMarks(report, counted(syncedBot), covered, true)
    expect(fake.queued).toEqual([])
    expect(fake.applied).toEqual([])
    // Kept on this device only, the mark goes once both cursors here cover it.
    pruneBotItemMarks(report, counted(localBot), covered, true)
    expect(fake.applied).toEqual([{ [listedKey]: null }])
  })
})

describe('withProvenAbsence', () => {
  const found = { [missingKey]: null, [listedKey]: { seen: 12 } }

  it("deletes a mark whose item the list lacks only when that list read the whole open set after the mark's change", () => {
    // Read before the mark was adopted here: the item may be one the list never saw.
    fake.touched = { [missingKey]: 6 }
    expect(withProvenAbsence(found, localBot, state({ openSetMarkSeq: 5 }))).toEqual({
      [listedKey]: { seen: 12 }
    })
    // Read after it: gone.
    expect(withProvenAbsence(found, localBot, state({ openSetMarkSeq: 6 }))).toEqual(found)
    // Read over several host calls: no proof either way.
    expect(withProvenAbsence(found, localBot, state({ openSetMarkSeq: null }))).toEqual({
      [listedKey]: { seen: 12 }
    })
    // A listed item's own row decides its fields without the proof.
    expect(
      withProvenAbsence({ [listedKey]: null }, localBot, state({ openSetMarkSeq: null }))
    ).toEqual({ [listedKey]: null })
  })
})

describe('advanceBotItemCursors', () => {
  const readMarks = { [listedKey]: { seen: 12 } }

  it('moves the shared cursor only from a list current as of now', () => {
    // Every listed row is read, but the list may lack an older unread item: a behind report moves nothing.
    advanceBotItemCursors(new Map([[botKey, state({ current: false })]]), [syncedBot], readMarks)
    fake.liveCurrent = false
    advanceBotItemCursors(new Map([[botKey, state()]]), [syncedBot], readMarks)
    expect(fake.seenSent).toEqual([])
    fake.liveCurrent = true
    advanceBotItemCursors(new Map([[botKey, state()]]), [syncedBot], readMarks)
    expect(fake.seenSent).toEqual(['e12'])
  })
})

import { describe, expect, it } from 'vitest'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import {
  botItemMarkKeysByBot,
  mergeBotItemActivityMarks
} from '../../../../../shared/bots/bot-item-activity-marks'
import {
  clearBotItemMarkPatch,
  botsWithItemMarkedUnread,
  isBotItemCleared,
  isBotItemUnread,
  pruneBotItemMarksPatch,
  readBotItemMarkPatch,
  unreadBotItemMarkPatch
} from './activity-inbox-bot-item-marks'

const bot = { id: 'b1', hostId: 'local' as const }

function item(uid: string, othersLast: number): BotItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these helpers read only uid and othersLastEventId.
  return { uid, othersLastEventId: `e${othersLast}` } as BotItem
}

describe('bot item activity marks', () => {
  it('reads, re-marks unread, clears, and resurfaces on the next event, all in event-id space', () => {
    const at5 = item('i1', 5)
    // Unseen by the bot cursor (3) and never read here.
    expect(isBotItemUnread(at5, 3, undefined)).toBe(true)
    const read = readBotItemMarkPatch(undefined, at5) ?? undefined
    expect(isBotItemUnread(at5, 3, read)).toBe(false)
    // Re-marked unread stays unread even once the bot cursor passes it.
    const unread = unreadBotItemMarkPatch(read, at5) ?? undefined
    expect(isBotItemUnread(at5, 9, unread)).toBe(true)
    // Reading again drops the manual unread.
    const reread = readBotItemMarkPatch(unread, at5) ?? undefined
    expect(reread?.unread).toBeUndefined()
    expect(isBotItemUnread(at5, 9, reread)).toBe(false)
    // Cleared at its newest event; a later event by someone else brings it back, unread.
    const cleared = clearBotItemMarkPatch(reread, at5)
    expect(isBotItemCleared(cleared, at5)).toBe(true)
    const at7 = item('i1', 7)
    expect(isBotItemCleared(cleared, at7)).toBe(false)
    expect(isBotItemUnread(at7, 5, cleared)).toBe(true)
  })

  it("a host too old to keep a cursor makes every item unread; pruning keeps only the bot's live items", () => {
    expect(isBotItemUnread(item('i1', 5), null, { seen: 9 })).toBe(true)
    const marks = {
      'local\u0000b1\u0000live': { seen: 1 },
      'local\u0000b1\u0000gone': { seen: 1 },
      'local\u0000b2\u0000other': { seen: 1 }
    }
    expect(pruneBotItemMarksPatch(marks, bot, [item('live', 1)])).toEqual({
      'local\u0000b1\u0000gone': null
    })
    // The one-pass grouping hands each bot exactly its own keys.
    const b1Keys = botItemMarkKeysByBot(marks).get('local\u0000b1')
    expect(b1Keys).toEqual(['local\u0000b1\u0000live', 'local\u0000b1\u0000gone'])
    expect(pruneBotItemMarksPatch(marks, bot, [item('live', 1)], b1Keys)).toEqual({
      'local\u0000b1\u0000gone': null
    })
  })

  it('expires manual unread overrides on newer events while preserving other marks', () => {
    const key = 'local\u0000b1\u0000i1'
    const marks = { [key]: { seen: 5, cleared: 3, unread: 5 } }
    const at5 = item('i1', 5)
    expect(pruneBotItemMarksPatch(marks, bot, [at5])).toBeNull()
    expect(isBotItemUnread(at5, 7, marks[key])).toBe(true)

    const at7 = item('i1', 7)
    expect(isBotItemUnread(at7, 7, marks[key])).toBe(false)
    const patch = pruneBotItemMarksPatch(marks, bot, [at7])
    expect(patch).toEqual({ [key]: { seen: 5, cleared: 3 } })
    const pruned = patch?.[key] ?? undefined
    const counted = new Set(['local\u0000b1'])
    expect(botsWithItemMarkedUnread(pruned ? { [key]: pruned } : {}, counted)).toEqual([])
    // An unread mark lights the dot only for a bot the inbox lists.
    expect(botsWithItemMarkedUnread(marks, counted)).toEqual(['local\u0000b1'])
    expect(botsWithItemMarkedUnread(marks, new Set(['local\u0000b2']))).toEqual([])
    expect(isBotItemUnread(at7, 5, pruned)).toBe(true)
    // Dropping an unread reads through it, so the host drops it too rather than keeping it as another
    // device's; the row reads the same, as e7 is still past it.
    const readThrough = pruneBotItemMarksPatch({ [key]: { unread: 5 } }, bot, [at7])
    expect(readThrough).toEqual({ [key]: { seen: 5 } })
    expect(isBotItemUnread(at7, 3, readThrough?.[key] ?? undefined)).toBe(true)
    expect(
      mergeBotItemActivityMarks({ i1: { unread: 5 } }, { i1: readThrough?.[key] ?? null })
    ).toEqual({ i1: { seen: 5 } })
    // Once the cursor covers it there is nothing left to keep.
    expect(
      pruneBotItemMarksPatch({ [key]: { unread: 5 } }, bot, [at7], undefined, {
        listed: [at7],
        seen: 5
      })
    ).toEqual({ [key]: null })
  })

  it("keeps a snoozed item's marks but not its unread, and drops a read mark the cursor covers", () => {
    const snoozed = item('snoozed', 5)
    const listed = item('listed', 6)
    const marks = {
      'local\u0000b1\u0000snoozed': { cleared: 5, unread: 5 },
      'local\u0000b1\u0000listed': { seen: 6 }
    }
    // Cursor below the read mark: the mark still decides the row, so it stays.
    expect(
      pruneBotItemMarksPatch(marks, bot, [snoozed, listed], undefined, {
        listed: [listed],
        seen: 5
      })
    ).toEqual({ 'local\u0000b1\u0000snoozed': { cleared: 5 } })
    // Cursor at the read mark: the row reads the same without it.
    expect(
      pruneBotItemMarksPatch(marks, bot, [snoozed, listed], undefined, {
        listed: [listed],
        seen: 6
      })
    ).toEqual({ 'local\u0000b1\u0000snoozed': { cleared: 5 }, 'local\u0000b1\u0000listed': null })
  })

  it("reads through an unlisted item's unread it drops, as the bot's cursor already read it", () => {
    const snoozed = item('snoozed', 5)
    const listed = item('listed', 6)
    const key = 'local\u0000b1\u0000snoozed'
    // Re-marked unread at e5 on a read row: the bot's cursor (or the mark's read) had passed e5 by then.
    const marks = { [key]: { unread: 5 } }
    // A visit whose cursor has caught up: the read-through mark decides nothing, so it goes.
    expect(
      pruneBotItemMarksPatch(marks, bot, [snoozed, listed], undefined, {
        listed: [listed],
        seen: 5
      })
    ).toEqual({ [key]: null })
    // A visit listed before that cursor (e4): the mark keeps the read the stale cursor misses, so the item
    // comes back from its snooze read, as it reads under the bot's cursor today. Dropping only the unread
    // would leave the host its unread, adopted back after every send: the dot would never settle.
    const patch = pruneBotItemMarksPatch(marks, bot, [snoozed, listed], undefined, {
      listed: [listed],
      seen: 4
    })
    expect(patch).toEqual({ [key]: { seen: 5 } })
    expect(isBotItemUnread(snoozed, 4, patch?.[key] ?? undefined)).toBe(false)
    expect(isBotItemUnread(snoozed, 4, undefined)).toBe(true)
    expect(isBotItemUnread(snoozed, 5, undefined)).toBe(false)
    expect(mergeBotItemActivityMarks({ snoozed: { unread: 5 } }, { snoozed: { seen: 5 } })).toEqual(
      {
        snoozed: { seen: 5 }
      }
    )
  })

  it('clear and unread keep an unread on a newer event than the row they act on', () => {
    const at7 = item('i1', 7)
    // Another window read and re-marked e8 unread; this one's list is still at e7.
    const adopted = { seen: 8, unread: 8 }
    // Clear sends no read past what it clears: the host keeps the higher read, and a retry means the same.
    expect(clearBotItemMarkPatch(adopted, at7)).toEqual({ seen: 7, cleared: 7, unread: 8 })
    expect(clearBotItemMarkPatch({ seen: 8 }, at7)).toEqual({ seen: 7, cleared: 7 })
    expect(clearBotItemMarkPatch({ seen: 7, unread: 7 }, at7)).toEqual({ seen: 7, cleared: 7 })
    expect(clearBotItemMarkPatch({ seen: 5 }, at7)).toEqual({ seen: 5, cleared: 7 })
    expect(clearBotItemMarkPatch(undefined, at7)).toEqual({ cleared: 7 })
    expect(unreadBotItemMarkPatch(adopted, at7)).toEqual({ seen: 8, unread: 8 })
    expect(unreadBotItemMarkPatch({ seen: 7 }, at7)).toEqual({ seen: 7, unread: 7 })
  })
})

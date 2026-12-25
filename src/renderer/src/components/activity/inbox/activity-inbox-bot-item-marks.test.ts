import { describe, expect, it } from 'vitest'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { botItemMarkKeysByBot } from '../../../../../shared/bots/items/bot-item-activity-marks'
import {
  botItemClearCursor,
  clearBotItemMarkPatch,
  botsWithItemMarkedUnread,
  isBotItemCleared,
  isBotItemUnread,
  pruneBotItemMarksPatch,
  readBotItemMarkPatch,
  unreadBotItemMarkPatch
} from './activity-inbox-bot-item-marks'

const bot = { id: 'b1', hostId: 'local' as const }

function item(uid: string, othersLast: number, last = othersLast): BotItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these helpers read only uid and event ids.
  return { uid, othersLastEventId: `e${othersLast}`, lastEventId: `e${last}` } as BotItem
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
    expect(isBotItemCleared(cleared, at5, 0)).toBe(true)
    const at7 = item('i1', 7)
    expect(isBotItemCleared(cleared, at7, 0)).toBe(false)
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
    expect(pruneBotItemMarksPatch({ [key]: { unread: 5 } }, bot, [at7])).toEqual({
      [key]: null
    })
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

  it("clears through the bot's cursor until anyone moves an item past it", () => {
    expect(isBotItemCleared(undefined, item('i1', 5, 8), 8)).toBe(true)
    // A newer event by anyone, the owner's own move into Needs you included, shows it again.
    expect(isBotItemCleared(undefined, item('i1', 5, 9), 8)).toBe(false)
    expect(isBotItemCleared(undefined, item('i1', 5, 8), 0)).toBe(false)
  })

  it('stamps a clear on the whole bot only below every Needs you item nobody picked', () => {
    const open = Array.from({ length: 600 }, (_, index) => item(`i${index}`, index + 1))
    const all = new Set(open.map((entry) => entry.uid))
    const none = () => false
    expect(botItemClearCursor(all, open, none)).toBe(600)
    // i300 is left out: the clear stops below it, and the picked items above it keep their own marks.
    const picked = new Set([...all].filter((uid) => uid !== 'i300'))
    expect(botItemClearCursor(picked, open, none)).toBe(300)
    // An item already cleared doesn't hold the clear back.
    expect(botItemClearCursor(picked, open, (entry) => entry.uid === 'i300')).toBe(600)
    // Nothing picked lies below the first one left out.
    expect(botItemClearCursor(new Set(['i5']), open, none)).toBe(0)
  })
})

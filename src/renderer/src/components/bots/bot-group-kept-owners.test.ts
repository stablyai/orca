import { describe, expect, it } from 'vitest'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import type { BotItemsListRead } from '../../../../shared/bots/bot-item-schema'
import { botKeptItemsHeld, botReadCovers, type KeptOwnerRead } from './bot-group-kept-owners'

const bot: BotRef = { id: 'a', hostId: 'local' }
const key = botRefKey(bot)
const row = makeTestBotItem(5, { status: 'done', lastActivityAt: 10 })

function readOf(list: BotItemsListRead | null): KeptOwnerRead {
  return { bot, list: { read: list } }
}
const list = (cursor?: string): BotItemsListRead => ({
  items: [],
  counts: {},
  seenEventId: 'e1',
  ...(cursor ? { nextClosedCursor: cursor } : {})
})

describe('botReadCovers', () => {
  it('covers a row when the read holds every Closed row', () => {
    expect(botReadCovers(readOf(list()), key, row)).toBe(true)
  })

  it('covers a row above where the read’s Closed rows end, not one below', () => {
    expect(botReadCovers(readOf(list('5:1')), key, row)).toBe(true)
    expect(botReadCovers(readOf(list('10:5')), key, row)).toBe(true)
    expect(botReadCovers(readOf(list('10:6')), key, row)).toBe(false)
    expect(botReadCovers(readOf(list('15:1')), key, row)).toBe(false)
  })

  it('covers nothing for a read not landed, another member, or an unreadable end', () => {
    expect(botReadCovers(readOf(null), key, row)).toBe(false)
    expect(botReadCovers(readOf(list()), 'other', row)).toBe(false)
    expect(botReadCovers(readOf(list()), undefined, row)).toBe(false)
    expect(botReadCovers(readOf(list('more')), key, row)).toBe(false)
  })
})

describe('botKeptItemsHeld', () => {
  it('notes kept rows their member’s read holds, unless already noted at that copy', () => {
    const noted = makeTestBotItem(6)
    const read = readOf({ ...list(), items: [row, noted, makeTestBotItem(7)] })
    const kept = new Map([
      [row.uid, key],
      [noted.uid, key],
      ['missing', key]
    ])
    const held = botKeptItemsHeld(kept, new Map([[noted.uid, noted]]), [read])
    expect([...held]).toEqual([[row.uid, row]])
  })

  it('notes a newer copy of a noted row, where the read now holds it', () => {
    const moved = { ...row, lastActivityAt: 30 }
    const read = readOf({ ...list(), items: [moved] })
    const held = botKeptItemsHeld(new Map([[row.uid, key]]), new Map([[row.uid, row]]), [read])
    expect([...held]).toEqual([[row.uid, moved]])
  })

  it('leaves a row another member’s read holds', () => {
    const other: KeptOwnerRead = {
      bot: { id: 'b', hostId: 'local' },
      list: { read: { ...list(), items: [row] } }
    }
    expect(botKeptItemsHeld(new Map([[row.uid, key]]), new Map(), [other]).size).toBe(0)
  })
})

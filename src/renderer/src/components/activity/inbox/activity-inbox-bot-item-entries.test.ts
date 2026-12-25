import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { botRefKey } from '@/lib/bot-hosts'
import { buildBotItemEntries, botItemsInNeedsYou } from './activity-inbox-bot-item-reads'
import { botItemMarkKey } from './activity-inbox-bot-item-marks'
import type { BotItemsNeedingYou } from './ActivityInboxBotRows'

const DAY_MS = 24 * 60 * 60 * 1000
const NOW = 100 * DAY_MS

function bot(hostId: string, itemsCleared?: number): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the entries read only id, hostId, name and itemsCleared.
  return { id: 'b1', hostId, name: `Seeded bot on ${hostId}`, itemsCleared } as unknown as Bot
}

function item(
  uid: string,
  overrides: Partial<Pick<BotItem, 'status' | 'snoozedUntil' | 'lastActivityAt'>> & {
    othersLast?: number
    last?: number
  } = {}
): BotItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: grouping and the entries read only these fields.
  return {
    uid,
    number: Number(uid.replace(/\D/g, '')),
    status: overrides.status ?? 'needs_you',
    snoozedUntil: overrides.snoozedUntil ?? null,
    lastActivityAt: overrides.lastActivityAt ?? NOW - DAY_MS,
    links: [],
    othersLastEventId: `e${overrides.othersLast ?? 5}`,
    lastEventId: `e${overrides.last ?? overrides.othersLast ?? 5}`
  } as unknown as BotItem
}

function state(read: readonly BotItem[], seen: number | null): BotItemsNeedingYou {
  const { items, open } = botItemsInNeedsYou(read, NOW)
  return { items, open, seen, landed: true, current: true, source: null }
}

describe('botItemsInNeedsYou', () => {
  it('lists what Home counts, including old questions that are awake', () => {
    const read = [
      item('u1'),
      item('u2', { snoozedUntil: NOW + DAY_MS }),
      item('u3', { lastActivityAt: NOW - 6 * DAY_MS }),
      item('u4', { status: 'done' }),
      item('u5', { status: 'working' })
    ]
    const { items, open, deadline } = botItemsInNeedsYou(read, NOW)
    expect(items.map((entry) => entry.uid)).toEqual(['u1', 'u3'])
    expect(open.map((entry) => entry.uid)).toEqual(['u1', 'u2', 'u3'])
    expect(deadline).toBe(NOW + DAY_MS)
  })
})

describe('buildBotItemEntries', () => {
  it('lists every Needs you item of each counted bot, read or not, except a cleared one', () => {
    const local = bot('local')
    const remote = bot('remote-1')
    // The cursor sits at 10: u11 (others moved it at 12) is unread, u12 and u14 (at 8) are read.
    const localRead = [
      item('u11', { othersLast: 12 }),
      item('u12', { othersLast: 8 }),
      item('u13', { othersLast: 9 }),
      item('u14', { othersLast: 8 }),
      item('u15', { snoozedUntil: NOW + DAY_MS }),
      item('u16', { lastActivityAt: NOW - 6 * DAY_MS }),
      item('u17', { status: 'done' })
    ]
    // The same bot id on another host is another bot: its items are its own rows.
    const remoteRead = [item('u11', { othersLast: 3 }), item('u21', { othersLast: 30 })]
    const itemsByBot = new Map([
      [botRefKey(local), state(localRead, 10)],
      [botRefKey(remote), state(remoteRead, 20)]
    ])
    const counted = new Map([
      [botRefKey(local), local],
      [botRefKey(remote), remote]
    ])
    // u13 was cleared at its newest event.
    const marks = { [botItemMarkKey(local, { uid: 'u13' })]: { cleared: 9 } }

    const entries = buildBotItemEntries(itemsByBot, counted, marks, null)
    expect(entries.map((entry) => [entry.key, entry.read])).toEqual([
      ['item:local\u0000b1:u11', false],
      ['item:local\u0000b1:u12', true],
      ['item:local\u0000b1:u14', true],
      ['item:local\u0000b1:u16', true],
      ['item:remote-1\u0000b1:u11', true],
      ['item:remote-1\u0000b1:u21', false]
    ])
    expect(entries.every((entry) => entry.todo === undefined)).toBe(true)
  })

  it("keeps the opened row once cleared, and lists an older host's items as to-dos", () => {
    const local = bot('local')
    const read = [item('u1', { othersLast: 4 }), item('u2', { othersLast: 4 })]
    const counted = new Map([[botRefKey(local), local]])
    const marks = {
      [botItemMarkKey(local, { uid: 'u1' })]: { cleared: 4 },
      [botItemMarkKey(local, { uid: 'u2' })]: { cleared: 4 }
    }
    const modern = new Map([[botRefKey(local), state(read, 1)]])
    expect(
      buildBotItemEntries(modern, counted, marks, 'item:local\u0000b1:u2').map((entry) => entry.key)
    ).toEqual(['item:local\u0000b1:u2'])

    const older = new Map([[botRefKey(local), state(read, null)]])
    expect(
      buildBotItemEntries(older, counted, marks, null).map((entry) => [entry.key, entry.todo])
    ).toEqual([
      ['item:local\u0000b1:u1', true],
      ['item:local\u0000b1:u2', true]
    ])
  })

  it('lists nothing for a bot that is not counted (paused, offline, or nothing needing you)', () => {
    const local = bot('local')
    const itemsByBot = new Map([[botRefKey(local), state([item('u1', { othersLast: 9 })], 1)]])
    expect(buildBotItemEntries(itemsByBot, new Map(), {}, null)).toEqual([])
  })
})

describe('buildBotItemEntries under a clear of every item', () => {
  it('keeps more items hidden than the host keeps marks for, until one moves past the clear', () => {
    const cleared = bot('local', 600)
    const items = Array.from({ length: 600 }, (_, index) =>
      item(`u${index + 1}`, { othersLast: index + 1 })
    )
    // The owner moved u1 into Needs you after the clear: its newest event is past it.
    items[0] = item('u1', { othersLast: 1, last: 700 })
    const entries = buildBotItemEntries(
      new Map([[botRefKey(cleared), state(items, 0)]]),
      new Map([[botRefKey(cleared), cleared]]),
      {},
      null
    )
    expect(entries.map((entry) => entry.item.uid)).toEqual(['u1'])
  })
})

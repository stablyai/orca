import { afterEach, describe, expect, it } from 'vitest'
import { publishBots, readBotHostEpoch } from '@/lib/bot-catalog-snapshot'
import { loadBotItemsList } from '../../../../../shared/bots/bot-items-list-load'
import type { BotItemsListRead } from '../../../../../shared/bots/bot-item-schema'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { stampBotItemsOpenSet } from './use-bot-items'

const open = (count: number, from = 1): BotItem[] =>
  Array.from({ length: count }, (_, index) =>
    makeTestBotItem(from + index, { status: 'needs_you' })
  )

const read = (items: BotItem[], extra: Partial<BotItemsListRead> = {}): BotItemsListRead => ({
  items,
  counts: { needs_you: items.length },
  seenEventId: 'e1',
  ...extra
})

afterEach(() => {
  publishBots([], { threadReplies: false, webhooks: undefined })
})

describe('open-set proof', () => {
  it('stamps a whole answer only when its rows prove one host call read the open items', () => {
    expect(stampBotItemsOpenSet(read(open(99)), 7, 'local').openSetMarkSeq).toBe(7)
    // Closed rows count too: the host answers one row per record it read, open or closed.
    const closed = [makeTestBotItem(500, { status: 'done' })]
    expect(stampBotItemsOpenSet(read([...open(98), ...closed]), 7, 'local').openSetMarkSeq).toBe(7)
    expect(
      stampBotItemsOpenSet(read([...open(99), ...closed]), 7, 'local').openSetMarkSeq
    ).toBeNull()
    expect(stampBotItemsOpenSet(read(open(100)), 7, 'local').openSetMarkSeq).toBeNull()
  })

  it('never stamps a two-call answer that lost a row between the calls: 101 open read, 100 shown', () => {
    // The host's loop, as shipped: a first page of 101 keeps 100 and reads on; the 101st closed meanwhile, so the
    // second page is empty, and the answer holds 100 open rows from two calls, plus the closed row.
    const first = open(101)
    const kept = first.slice(0, 100)
    const closedMeanwhile = { ...first[100], status: 'done' as const }
    expect(
      stampBotItemsOpenSet(read([...kept, closedMeanwhile]), 7, 'local').openSetMarkSeq
    ).toBeNull()
    // And when the closed read dedupes one of the kept rows into Closed: 99 open, 1 closed, 100 rows.
    const movedIntoClosed = { ...kept[0], status: 'done' as const }
    expect(
      stampBotItemsOpenSet(read([...kept.slice(1), movedIntoClosed]), 7, 'local').openSetMarkSeq
    ).toBeNull()
  })

  it('never stamps an answer from a host that judges its own marks', () => {
    publishBots([], {
      threadReplies: false,
      webhooks: undefined,
      itemsWatermark: { value: true, epoch: readBotHostEpoch('local') ?? 0, runtimeId: undefined }
    })
    expect(stampBotItemsOpenSet(read(open(3)), 7, 'local').openSetMarkSeq).toBeNull()
  })

  it("an unchanged first page keeps the held rows but takes the fresh call's proof", async () => {
    const items = open(3)
    const previous = read(items, { openSetMarkSeq: 5 })
    const fresh = await loadBotItemsList(
      async () => read(open(3), { openSetMarkSeq: 9 }),
      previous,
      { whole: true, parts: [], more: false }
    )
    expect(fresh.items).toBe(previous.items)
    expect(fresh.openSetMarkSeq).toBe(9)

    const unproven = await loadBotItemsList(
      async () => read(open(3), { openSetMarkSeq: null }),
      fresh,
      { whole: true, parts: [], more: false }
    )
    expect(unproven.openSetMarkSeq).toBeNull()
  })

  it('a read of named items carries no proof of its own: the held one stands', async () => {
    const previous = read(open(3), { openSetMarkSeq: 5 })
    const merged = await loadBotItemsList(
      async () => read([makeTestBotItem(2, { status: 'needs_you', title: 'renamed' })]),
      previous,
      { whole: false, parts: [open(3)[1].uid], more: false }
    )
    expect(merged.items.map((item) => item.title)).toContain('renamed')
    expect(merged.openSetMarkSeq).toBe(5)
  })
})

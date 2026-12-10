import { describe, expect, it } from 'vitest'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import {
  NO_ACTIVITY_INBOX_RANKS,
  orderActivityInboxEntries,
  sameActivityInboxRanks,
  sortsAsUnread,
  type ActivityInboxRanks
} from './activity-inbox-order'

type Kind = 'item' | 'agent' | 'access'

function entry(
  key: string,
  at: number,
  overrides: { kind?: Kind; read?: boolean; todo?: true } = {}
): ActivityInboxEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the order reads only kind, key, at, read and todo.
  return {
    kind: overrides.kind ?? 'item',
    key,
    at,
    read: overrides.read ?? false,
    ...(overrides.todo ? { todo: true } : {})
  } as unknown as ActivityInboxEntry
}

const keys = (entries: readonly ActivityInboxEntry[]): string[] => entries.map((e) => e.key)

describe('sortsAsUnread', () => {
  it('ranks unread news and every to-do first, read news after', () => {
    expect(sortsAsUnread(entry('a', 1))).toBe(true)
    expect(sortsAsUnread(entry('b', 1, { read: true }))).toBe(false)
    expect(sortsAsUnread(entry('c', 1, { read: true, todo: true }))).toBe(true)
    expect(sortsAsUnread(entry('d', 1, { kind: 'access' }))).toBe(true)
  })
})

/** One visit: each call orders against the committed ranks, then commits, as a committed render does. */
function visit() {
  let committed: ActivityInboxRanks = NO_ACTIVITY_INBOX_RANKS
  return {
    order: (entries: readonly ActivityInboxEntry[]): string[] => {
      const { ordered, ranks } = orderActivityInboxEntries(committed, entries)
      committed = ranks
      return keys(ordered)
    },
    reset: () => {
      committed = NO_ACTIVITY_INBOX_RANKS
    },
    committed: () => committed
  }
}

describe('orderActivityInboxEntries', () => {
  it('lists unread and to-dos above read, newest first within each, in both modes alike', () => {
    const entries = [
      entry('read-new', 50, { read: true }),
      entry('unread-old', 10),
      entry('todo-read', 20, { kind: 'agent', read: true, todo: true }),
      entry('access', 5, { kind: 'access' }),
      entry('read-old', 1, { read: true }),
      entry('unread-new', 40)
    ]
    expect(visit().order(entries)).toEqual([
      'unread-new',
      'todo-read',
      'unread-old',
      'access',
      'read-new',
      'read-old'
    ])
    // The input is left as it was.
    expect(keys(entries)[0]).toBe('read-new')
  })

  it('breaks a tie in time by key, whatever order the rows come in', () => {
    const a = entry('item:b', 7)
    const b = entry('item:a', 7)
    expect(visit().order([a, b])).toEqual(['item:a', 'item:b'])
    expect(visit().order([b, a])).toEqual(['item:a', 'item:b'])
  })

  it('keeps a row where it is when you read it, re-mark it unread, or mark all read', () => {
    const { order } = visit()
    expect(order([entry('u1', 30), entry('u2', 20), entry('r1', 25, { read: true })])).toEqual([
      'u1',
      'u2',
      'r1'
    ])
    // Opening u1 reads it, at the same time: it stays first.
    expect(
      order([entry('u1', 30, { read: true }), entry('u2', 20), entry('r1', 25, { read: true })])
    ).toEqual(['u1', 'u2', 'r1'])
    // Re-marking r1 unread leaves it below.
    expect(order([entry('u1', 30, { read: true }), entry('u2', 20), entry('r1', 25)])).toEqual([
      'u1',
      'u2',
      'r1'
    ])
    // Mark all read: nothing moves.
    expect(
      order([
        entry('u1', 30, { read: true }),
        entry('u2', 20, { read: true }),
        entry('r1', 25, { read: true })
      ])
    ).toEqual(['u1', 'u2', 'r1'])
  })

  it('keeps a read to-do in the top group once it is answered with no new time', () => {
    const { order } = visit()
    const asked = [
      entry('t1', 10, { kind: 'agent', read: true, todo: true }),
      entry('r1', 20, { read: true })
    ]
    expect(order(asked)).toEqual(['t1', 'r1'])
    // Answered: no longer a to-do, read, same time. It stays above the newer read row.
    expect(
      order([entry('t1', 10, { kind: 'agent', read: true }), entry('r1', 20, { read: true })])
    ).toEqual(['t1', 'r1'])
  })

  it('changes nothing it is given, so a render React discards leaves the committed groups as they were', () => {
    const { order, committed } = visit()
    order([entry('a', 10), entry('b', 20, { read: true })])
    const before = committed()
    // a is read now: it keeps its unread-group place above the newer read b.
    const now = [entry('a', 10, { read: true }), entry('b', 20)]
    // A render React throws away (suspended, aborted) orders without a's row and is never committed.
    const discarded = orderActivityInboxEntries(before, [now[1]])
    expect(keys(discarded.ordered)).toEqual(['b'])
    expect(committed()).toBe(before)
    expect([...before.keys()]).toEqual(['a', 'b'])
    // The render that commits still finds a's group, so a stays above b.
    expect(keys(orderActivityInboxEntries(before, now).ordered)).toEqual(['a', 'b'])
  })

  it('orders the same when a render runs it twice, and the second pass commits nothing new', () => {
    const { order, committed } = visit()
    order([entry('u1', 10), entry('r1', 20, { read: true })])
    const flipped = [entry('u1', 10, { read: true }), entry('r1', 20)]
    const first = orderActivityInboxEntries(committed(), flipped)
    const second = orderActivityInboxEntries(committed(), flipped)
    expect(keys(second.ordered)).toEqual(keys(first.ordered))
    expect(keys(first.ordered)).toEqual(['u1', 'r1'])
    expect(sameActivityInboxRanks(committed(), first.ranks)).toBe(true)
  })

  it('re-ranks a row by its state now once it has new activity', () => {
    const { order } = visit()
    order([entry('u1', 30), entry('r1', 10, { read: true })])
    // Someone moved r1: its time advanced and it is unread again, so it rises.
    expect(order([entry('u1', 30), entry('r1', 40)])).toEqual(['r1', 'u1'])
    // u1 read, then new activity while read: it ranks read now.
    expect(order([entry('u1', 50, { read: true }), entry('r1', 40)])).toEqual(['r1', 'u1'])
  })

  it('groups afresh after reset, and ranks a new row by its state now', () => {
    const inbox = visit()
    inbox.order([entry('u1', 30), entry('u2', 20)])
    const read = [entry('u1', 30, { read: true }), entry('u2', 20), entry('n1', 5)]
    // n1 is new this visit: unread, so above u1 kept in its group.
    expect(inbox.order(read)).toEqual(['u1', 'u2', 'n1'])
    inbox.reset()
    expect(inbox.order(read)).toEqual(['u2', 'n1', 'u1'])
  })

  it('forgets a row that left the list, so it ranks fresh if it comes back', () => {
    const { order } = visit()
    order([entry('u1', 30), entry('u2', 20)])
    // u1 leaves (cleared or answered).
    order([entry('u2', 20)])
    // Back at the same time, now read: no kept group, so it ranks read.
    expect(order([entry('u1', 30, { read: true }), entry('u2', 20)])).toEqual(['u2', 'u1'])
  })
})

describe('sameActivityInboxRanks', () => {
  it("compares each row's time and group", () => {
    const a = orderActivityInboxEntries(NO_ACTIVITY_INBOX_RANKS, [
      entry('x', 1),
      entry('y', 2, { read: true })
    ]).ranks
    const b = orderActivityInboxEntries(NO_ACTIVITY_INBOX_RANKS, [
      entry('x', 1),
      entry('y', 2, { read: true })
    ]).ranks
    expect(sameActivityInboxRanks(a, b)).toBe(true)
    const moved = orderActivityInboxEntries(NO_ACTIVITY_INBOX_RANKS, [
      entry('x', 3),
      entry('y', 2, { read: true })
    ]).ranks
    expect(sameActivityInboxRanks(a, moved)).toBe(false)
    expect(
      sameActivityInboxRanks(
        a,
        orderActivityInboxEntries(NO_ACTIVITY_INBOX_RANKS, [entry('x', 1)]).ranks
      )
    ).toBe(false)
  })
})

import { describe, expect, it } from 'vitest'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { filterActivityInboxEntries } from './activity-inbox-filters'
import { orderActivityInboxEntries } from './activity-inbox-order'

type Kind = ActivityInboxEntry['kind']

function entry(
  key: string,
  at: number,
  overrides: { kind?: Kind; read?: boolean; todo?: true; bot?: string } = {}
): ActivityInboxEntry {
  const bot = { name: overrides.bot ?? 'Sample bot' }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ordering and these filters read only the fields given.
  return {
    kind: overrides.kind ?? 'item',
    key,
    at,
    bot,
    read: overrides.read ?? false,
    ...(overrides.todo ? { todo: true } : {}),
    item: { title: key, number: 1 },
    request: { requester: { name: '', handle: '' }, source: 'slack' },
    thread: { tab: {}, worktree: {} }
  } as unknown as ActivityInboxEntry
}

function listed(
  entries: readonly ActivityInboxEntry[],
  { unreadsOnly = true, searchQuery = '' } = {}
): string[] {
  return filterActivityInboxEntries(orderActivityInboxEntries(entries), {
    unreadsOnly,
    popoverItemKey: null,
    statusFilter: 'all',
    searchQuery
  }).map(({ key }) => key)
}

describe('orderActivityInboxEntries', () => {
  it('lists a row that becomes unread with no new activity by its time, under Unreads and search', () => {
    const rows = (read: boolean): ActivityInboxEntry[] => [
      entry('4d', 10),
      entry('1d', 40, { read }),
      entry('2d', 30, { bot: 'Other' }),
      entry('now', 50)
    ]
    const search = { searchQuery: 'sample' }
    expect(listed(rows(true), search)).toEqual(['now', '4d'])
    expect(listed(rows(false), search)).toEqual(['now', '1d', '4d'])
    expect(listed(rows(false))).toEqual(['now', '1d', '2d', '4d'])
  })

  it('orders every kind by time, whether read, a to-do or neither', () => {
    const rows = [
      entry('access', 20, { kind: 'access' }),
      entry('unread', 10),
      entry('todo', 30, { kind: 'agent', read: true, todo: true }),
      entry('read', 40, { read: true })
    ]
    expect(listed(rows, { unreadsOnly: false })).toEqual(['read', 'todo', 'access', 'unread'])
    expect(listed(rows)).toEqual(['todo', 'access', 'unread'])
  })

  it('breaks a tie in time by key, whatever order the rows come in', () => {
    const rows = [entry('b', 7), entry('a', 7, { read: true }), entry('c', 7, { kind: 'access' })]
    const all = { unreadsOnly: false }
    expect(listed(rows, all)).toEqual(['a', 'b', 'c'])
    expect(listed(rows.toReversed(), all)).toEqual(['a', 'b', 'c'])
  })
})

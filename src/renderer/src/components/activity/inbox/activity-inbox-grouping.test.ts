import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import {
  activityInboxGroupKey,
  activityInboxListRows,
  displayedActivityInboxEntries,
  groupActivityInboxEntries,
  pickableActivityInboxEntries,
  toggleActivityInboxGroupCollapsed,
  UNGROUPED_ACTIVITY_INBOX_GROUP_KEY,
  visibleActivityInboxEntries
} from './activity-inbox-grouping'
import { createActivityInboxSelection } from './activity-inbox-selection'

function makeBot(id: string, hostId: string, name: string): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial fixture holding only the fields grouping reads.
  return { id, hostId, name } as Bot
}

const BOT_A = makeBot('bot-a', 'local', 'Bot A')
const BOT_B = makeBot('bot-b', 'local', 'Bot B')
const BOT_A_OTHER_HOST = makeBot('bot-a', 'paired', 'Bot A (paired)')

type EntryOverrides = { read?: boolean; gone?: true; openedOnly?: true; todo?: true }

function makeAgentEntry(
  key: string,
  bot: Bot | null,
  overrides: EntryOverrides = {}
): ActivityInboxEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial fixture holding only the fields grouping reads.
  return {
    kind: 'agent',
    key,
    at: 1_000,
    ask: false,
    read: overrides.read ?? false,
    ...(overrides.todo ? { todo: true } : {}),
    ...(overrides.gone ? { gone: true } : {}),
    ...(overrides.openedOnly ? { openedOnly: true } : {}),
    bot,
    thread: {}
  } as unknown as ActivityInboxEntry
}

function makeItemEntry(key: string, bot: Bot, overrides: EntryOverrides = {}): ActivityInboxEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial fixture holding only the fields grouping reads.
  return {
    kind: 'item',
    key,
    at: 1_000,
    read: overrides.read ?? false,
    ...(overrides.todo ? { todo: true } : {}),
    ...(overrides.gone ? { gone: true } : {}),
    ...(overrides.openedOnly ? { openedOnly: true } : {}),
    bot,
    item: { uid: key }
  } as unknown as ActivityInboxEntry
}

function makeAccessEntry(
  key: string,
  bot: Bot | null,
  overrides: EntryOverrides = {}
): ActivityInboxEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a partial fixture holding only the fields grouping reads.
  return {
    kind: 'access',
    key,
    at: 1_000,
    ...(overrides.gone ? { gone: true } : {}),
    ...(overrides.openedOnly ? { openedOnly: true } : {}),
    bot,
    request: {}
  } as unknown as ActivityInboxEntry
}

const keysOf = (entries: readonly ActivityInboxEntry[]): string[] =>
  entries.map((entry) => entry.key)

describe('groupActivityInboxEntries with grouping off', () => {
  it('keeps the current flat list untouched', () => {
    const entries = [
      makeAgentEntry('agent:1', BOT_A),
      makeItemEntry('item:1', BOT_B),
      makeAgentEntry('agent:2', null),
      makeAccessEntry('access:1', BOT_A)
    ]
    const groups = groupActivityInboxEntries(entries, false)
    expect(groups).toHaveLength(1)
    expect(groups[0].bot).toBeNull()
    expect(keysOf(groups[0].entries)).toEqual(keysOf(entries))
    expect(groups[0].entries[0]).toBe(entries[0])
  })

  it('returns no groups for an empty list', () => {
    expect(groupActivityInboxEntries([], false)).toEqual([])
    expect(groupActivityInboxEntries([], true)).toEqual([])
  })
})

describe('groupActivityInboxEntries with grouping on', () => {
  it('groups entries per bot in first-appearance order, keeping list order inside each group', () => {
    const entries = [
      makeItemEntry('item:b1', BOT_B),
      makeAgentEntry('agent:a1', BOT_A),
      makeItemEntry('item:a1', BOT_A),
      makeAgentEntry('agent:b1', BOT_B)
    ]
    const groups = groupActivityInboxEntries(entries, true)
    expect(groups.map((group) => group.bot?.name)).toEqual(['Bot B', 'Bot A'])
    expect(keysOf(groups[0].entries)).toEqual(['item:b1', 'agent:b1'])
    expect(keysOf(groups[1].entries)).toEqual(['agent:a1', 'item:a1'])
    expect(groups[0].key).toBe(activityInboxGroupKey(BOT_B))
    expect(groups[1].key).toBe(activityInboxGroupKey(BOT_A))
  })

  it('treats the same bot id on different hosts as different bots', () => {
    const entries = [
      makeAgentEntry('agent:local', BOT_A),
      makeAgentEntry('agent:paired', BOT_A_OTHER_HOST)
    ]
    const groups = groupActivityInboxEntries(entries, true)
    expect(groups).toHaveLength(2)
    expect(groups[0].bot).toBe(BOT_A)
    expect(groups[1].bot).toBe(BOT_A_OTHER_HOST)
    expect(groups[0].key).not.toBe(groups[1].key)
  })

  it('puts entries with no bot in a trailing remainder group, even when one comes first', () => {
    const entries = [
      makeAgentEntry('agent:none', null),
      makeItemEntry('item:a1', BOT_A),
      makeAccessEntry('access:none', null),
      makeAccessEntry('access:a1', BOT_A)
    ]
    const groups = groupActivityInboxEntries(entries, true)
    expect(groups.map((group) => group.key)).toEqual([
      activityInboxGroupKey(BOT_A),
      UNGROUPED_ACTIVITY_INBOX_GROUP_KEY
    ])
    expect(groups[0].bot).toBe(BOT_A)
    expect(keysOf(groups[0].entries)).toEqual(['item:a1', 'access:a1'])
    expect(groups[1].bot).toBeNull()
    expect(keysOf(groups[1].entries)).toEqual(['agent:none', 'access:none'])
  })

  it('counts unread news per group, excluding access requests and rows kept only because opened', () => {
    const entries = [
      makeAgentEntry('agent:a-unread', BOT_A),
      makeAgentEntry('agent:a-read', BOT_A, { read: true }),
      makeAgentEntry('agent:a-todo', BOT_A, { todo: true }),
      makeItemEntry('item:a-unread', BOT_A),
      makeAccessEntry('access:a1', BOT_A),
      makeAgentEntry('agent:a-kept', BOT_A, { openedOnly: true }),
      makeItemEntry('item:a-gone', BOT_A, { gone: true }),
      makeAgentEntry('agent:none-unread', null)
    ]
    const groups = groupActivityInboxEntries(entries, true)
    expect(groups[0].unreadCount).toBe(3)
    expect(groups[1].key).toBe(UNGROUPED_ACTIVITY_INBOX_GROUP_KEY)
    expect(groups[1].unreadCount).toBe(1)
  })
})

describe('collapsed groups', () => {
  const entries = [
    makeAgentEntry('agent:a1', BOT_A),
    makeAgentEntry('agent:b1', BOT_B),
    makeAgentEntry('agent:none', null)
  ]
  const groups = groupActivityInboxEntries(entries, true)
  const botAKey = activityInboxGroupKey(BOT_A)

  it('toggles a group without mutating the previous set', () => {
    const collapsed = toggleActivityInboxGroupCollapsed(new Set<string>(), botAKey)
    expect([...collapsed]).toEqual([botAKey])
    const expanded = toggleActivityInboxGroupCollapsed(collapsed, botAKey)
    expect(expanded.has(botAKey)).toBe(false)
    expect(collapsed.has(botAKey)).toBe(true)
  })

  it('hides a collapsed group from the visible entries', () => {
    const collapsed = new Set([botAKey])
    expect(keysOf(visibleActivityInboxEntries(groups, collapsed))).toEqual([
      'agent:b1',
      'agent:none'
    ])
    expect(keysOf(visibleActivityInboxEntries(groups, new Set<string>()))).toEqual([
      'agent:a1',
      'agent:b1',
      'agent:none'
    ])
  })

  it('drops a collapsed group entries from the list rows but keeps its header', () => {
    const expanded = activityInboxListRows(groups, new Set<string>(), true)
    expect(
      expanded.map((row) => (row.type === 'header' ? `header:${row.group.key}` : row.entry.key))
    ).toEqual([
      `header:${botAKey}`,
      'agent:a1',
      `header:${activityInboxGroupKey(BOT_B)}`,
      'agent:b1',
      `header:${UNGROUPED_ACTIVITY_INBOX_GROUP_KEY}`,
      'agent:none'
    ])
    const collapsedRows = activityInboxListRows(groups, new Set([botAKey]), true)
    expect(
      collapsedRows.map((row) =>
        row.type === 'header' ? `header:${row.group.key}` : row.entry.key
      )
    ).toEqual([
      `header:${botAKey}`,
      `header:${activityInboxGroupKey(BOT_B)}`,
      'agent:b1',
      `header:${UNGROUPED_ACTIVITY_INBOX_GROUP_KEY}`,
      'agent:none'
    ])
  })

  it('marks only each group first entry as groupFirst', () => {
    const rows = activityInboxListRows(groups, new Set<string>(), true)
    const entryRows = rows.filter((row) => row.type === 'entry')
    expect(entryRows.map((row) => row.groupFirst)).toEqual([true, true, true])
  })
})

describe('activityInboxListRows without headers', () => {
  it('is the flat entry list, with only the first entry groupFirst', () => {
    const entries = [makeAgentEntry('agent:1', BOT_A), makeAgentEntry('agent:2', BOT_B)]
    const groups = groupActivityInboxEntries(entries, false)
    const rows = activityInboxListRows(groups, new Set<string>(), false)
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ type: 'entry', groupFirst: true })
    expect(rows[1]).toMatchObject({ type: 'entry', groupFirst: false })
    if (rows[0].type === 'entry' && rows[1].type === 'entry') {
      expect([rows[0].entry, rows[1].entry]).toEqual(entries)
    }
    expect(keysOf(visibleActivityInboxEntries(groups, new Set<string>()))).toEqual(keysOf(entries))
  })
})

describe('pickable entries follow the displayed order', () => {
  const interleaved = [
    makeAgentEntry('agent:a1', BOT_A),
    makeAgentEntry('agent:b1', BOT_B),
    makeAgentEntry('agent:a2', BOT_A)
  ]

  function rangeSelection(rows: ReturnType<typeof activityInboxListRows>, toKey: string) {
    const selection = createActivityInboxSelection()
    selection.setPickable(pickableActivityInboxEntries(rows).map((entry) => entry.key))
    selection.toggle('agent:a1', false)
    selection.toggle(toKey, true)
    return [...selection.keys()].sort()
  }

  it('picks only the displayed interval when grouping reorders rows', () => {
    const rows = activityInboxListRows(
      groupActivityInboxEntries(interleaved, true),
      new Set(),
      true
    )
    expect(keysOf(displayedActivityInboxEntries(rows))).toEqual([
      'agent:a1',
      'agent:a2',
      'agent:b1'
    ])
    expect(keysOf(pickableActivityInboxEntries(rows))).toEqual(['agent:a1', 'agent:a2', 'agent:b1'])
    // Shift-selecting a2 must not sweep in b1, which the flat order placed between them.
    expect(rangeSelection(rows, 'agent:a2')).toEqual(['agent:a1', 'agent:a2'])
  })

  it('keeps the flat order and range when grouping is off', () => {
    const rows = activityInboxListRows(
      groupActivityInboxEntries(interleaved, false),
      new Set(),
      false
    )
    expect(keysOf(pickableActivityInboxEntries(rows))).toEqual(['agent:a1', 'agent:b1', 'agent:a2'])
    expect(rangeSelection(rows, 'agent:a2')).toEqual(['agent:a1', 'agent:a2', 'agent:b1'])
  })

  it('leaves collapsed groups and non-news rows out of the pickable sequence', () => {
    const entries = [...interleaved, makeAccessEntry('access:a3', BOT_A)]
    const collapsed = new Set([activityInboxGroupKey(BOT_B)])
    const rows = activityInboxListRows(groupActivityInboxEntries(entries, true), collapsed, true)
    expect(keysOf(displayedActivityInboxEntries(rows))).toEqual([
      'agent:a1',
      'agent:a2',
      'access:a3'
    ])
    expect(keysOf(pickableActivityInboxEntries(rows))).toEqual(['agent:a1', 'agent:a2'])
    expect(rangeSelection(rows, 'agent:a2')).toEqual(['agent:a1', 'agent:a2'])
  })
})

// Group-by-bot for the inbox: one collapsible group per bot, entries without a bot in a trailing remainder
// group. Grouping only reorders the rows it is given: with it off there is one group holding the list as-is.
import { botRefKey } from '@/lib/bot-hosts'
import type { Bot } from '../../../../../shared/bot-types'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { isActivityInboxEntryNews, isActivityInboxEntryUnread } from './activity-inbox-entry-state'

export const UNGROUPED_ACTIVITY_INBOX_GROUP_KEY = 'ungrouped'
const FLAT_ACTIVITY_INBOX_GROUP_KEY = 'all'

export type ActivityInboxGroup = {
  key: string
  /** The bot whose entries these are; null for the flat list and for activity belonging to no bot. */
  bot: Bot | null
  entries: ActivityInboxEntry[]
  /** Unread news rows, matching how the rail counts them: access requests and opened-only rows are not news. */
  unreadCount: number
}

export type ActivityInboxListRow =
  | { type: 'header'; group: ActivityInboxGroup }
  | { type: 'entry'; entry: ActivityInboxEntry; groupFirst: boolean }

export function activityInboxGroupKey(bot: Bot | null): string {
  return bot ? `bot:${botRefKey(bot)}` : UNGROUPED_ACTIVITY_INBOX_GROUP_KEY
}

function countUnread(entries: readonly ActivityInboxEntry[]): number {
  let count = 0
  for (const entry of entries) {
    if (isActivityInboxEntryUnread(entry) && !entry.gone && !entry.openedOnly) {
      count += 1
    }
  }
  return count
}

/**
 * The entries in display groups. Off: one group with the entries untouched. On: groups in the order their
 * first entry appears, each keeping the list's order (unread above read), with the no-bot remainder last.
 */
export function groupActivityInboxEntries(
  entries: readonly ActivityInboxEntry[],
  groupByBot: boolean
): ActivityInboxGroup[] {
  if (!groupByBot) {
    return entries.length === 0
      ? []
      : [
          {
            key: FLAT_ACTIVITY_INBOX_GROUP_KEY,
            bot: null,
            entries: [...entries],
            unreadCount: countUnread(entries)
          }
        ]
  }
  const byBot = new Map<string, ActivityInboxGroup>()
  const ungrouped: ActivityInboxGroup = {
    key: UNGROUPED_ACTIVITY_INBOX_GROUP_KEY,
    bot: null,
    entries: [],
    unreadCount: 0
  }
  for (const entry of entries) {
    const bot = entry.bot
    if (bot === null) {
      ungrouped.entries.push(entry)
      continue
    }
    const key = activityInboxGroupKey(bot)
    let group = byBot.get(key)
    if (group === undefined) {
      group = { key, bot, entries: [], unreadCount: 0 }
      byBot.set(key, group)
    }
    group.entries.push(entry)
  }
  const groups = [...byBot.values()]
  if (ungrouped.entries.length > 0) {
    groups.push(ungrouped)
  }
  for (const group of groups) {
    group.unreadCount = countUnread(group.entries)
  }
  return groups
}

/** `collapsed` with one group flipped, as a new set; the input is never mutated. */
export function toggleActivityInboxGroupCollapsed(
  collapsed: ReadonlySet<string>,
  groupKey: string
): ReadonlySet<string> {
  const next = new Set(collapsed)
  if (next.has(groupKey)) {
    next.delete(groupKey)
  } else {
    next.add(groupKey)
  }
  return next
}

/** The entries the list actually displays, in display order: a collapsed group's rows are hidden. */
export function displayedActivityInboxEntries(
  rows: readonly ActivityInboxListRow[]
): ActivityInboxEntry[] {
  const displayed: ActivityInboxEntry[] = []
  for (const row of rows) {
    if (row.type === 'entry') {
      displayed.push(row.entry)
    }
  }
  return displayed
}

/**
 * The pickable rows in display order, so a shift-range picks the rows between its endpoints as shown.
 * Grouping reorders them; a collapsed group's rows are hidden and never fall inside a range.
 */
export function pickableActivityInboxEntries(
  rows: readonly ActivityInboxListRow[]
): ActivityInboxEntry[] {
  return displayedActivityInboxEntries(rows).filter(isActivityInboxEntryNews)
}

/** Every entry of the expanded groups, in display order: what keyboard navigation can reach. */
export function visibleActivityInboxEntries(
  groups: readonly ActivityInboxGroup[],
  collapsedGroups: ReadonlySet<string>
): ActivityInboxEntry[] {
  const visible: ActivityInboxEntry[] = []
  for (const group of groups) {
    if (!collapsedGroups.has(group.key)) {
      visible.push(...group.entries)
    }
  }
  return visible
}

/**
 * The virtual list's rows: a header per group (only when grouping), then its entries unless collapsed.
 * `groupFirst` marks each group's first entry, whose hover actions stay inset under its header.
 */
export function activityInboxListRows(
  groups: readonly ActivityInboxGroup[],
  collapsedGroups: ReadonlySet<string>,
  showHeaders: boolean
): ActivityInboxListRow[] {
  const rows: ActivityInboxListRow[] = []
  for (const group of groups) {
    if (showHeaders) {
      rows.push({ type: 'header', group })
    }
    if (showHeaders && collapsedGroups.has(group.key)) {
      continue
    }
    group.entries.forEach((entry, index) => {
      rows.push({ type: 'entry', entry, groupFirst: index === 0 })
    })
  }
  return rows
}

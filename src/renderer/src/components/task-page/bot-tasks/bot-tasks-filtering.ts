import type { Bot } from '../../../../../shared/bot-types'
import {
  botItemActivityAt,
  isBotItemSnoozed,
  isOpenBotItemStatus,
  type BotItem
} from '../../../../../shared/bots/bot-items'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export type BotTasksStatusFilter =
  | 'open'
  | 'needs_you'
  | 'working'
  | 'waiting'
  | 'planned'
  | 'closed'

export type BotTaskEntry = {
  /** Stable cross-machine key: `${bot.hostId}\0${item.uid}`. */
  key: string
  botKey: string
  bot: Bot
  hostLabel: string | null
  item: BotItem
}

export type BotTasksFilterState = {
  status: BotTasksStatusFilter
  hostId: ExecutionHostId | null
  botKeys: readonly string[] | null
  query: string
}

export const INITIAL_BOT_TASKS_FILTER: BotTasksFilterState = {
  status: 'open',
  hostId: null,
  botKeys: null,
  query: ''
}

export type BotTasksStatusCounts = {
  open: number
  needs_you: number
  working: number
  waiting: number
  planned: number
  closed: number
}

export type BotTaskSectionId =
  | 'needs_you'
  | 'working'
  | 'waiting'
  | 'planned'
  | 'snoozed'
  | 'closed'

export const BOT_TASK_SECTION_ORDER: readonly BotTaskSectionId[] = [
  'needs_you',
  'working',
  'waiting',
  'planned',
  'snoozed',
  'closed'
]

/** Deduplicates entries by `${hostId}\0${uid}` and sorts newest activity first. */
export function dedupeAndSortBotTasks(
  entries: readonly BotTaskEntry[],
  now = Date.now()
): BotTaskEntry[] {
  const seen = new Set<string>()
  const unique: BotTaskEntry[] = []
  for (const entry of entries) {
    if (seen.has(entry.key)) {
      continue
    }
    seen.add(entry.key)
    unique.push(entry)
  }
  return unique.toSorted((a, b) => botItemActivityAt(b.item, now) - botItemActivityAt(a.item, now))
}

function matchesScope(
  entry: BotTaskEntry,
  filter: Pick<BotTasksFilterState, 'hostId' | 'botKeys' | 'query'>
): boolean {
  if (filter.hostId !== null && entry.bot.hostId !== filter.hostId) {
    return false
  }
  if (filter.botKeys && filter.botKeys.length > 0 && !filter.botKeys.includes(entry.botKey)) {
    return false
  }
  const q = filter.query.trim().toLowerCase()
  if (!q) {
    return true
  }
  const num = `#${entry.item.number}`
  return (
    entry.item.title.toLowerCase().includes(q) ||
    num.includes(q) ||
    String(entry.item.number) === q ||
    (entry.item.description?.toLowerCase().includes(q) ?? false) ||
    entry.bot.name.toLowerCase().includes(q) ||
    (entry.hostLabel?.toLowerCase().includes(q) ?? false)
  )
}

/** Counts per status tab respecting active machine, bot, and search filters. */
export function countBotTasksByStatus(
  entries: readonly BotTaskEntry[],
  filter: Pick<BotTasksFilterState, 'hostId' | 'botKeys' | 'query'>,
  now: number
): BotTasksStatusCounts {
  const counts: BotTasksStatusCounts = {
    open: 0,
    needs_you: 0,
    working: 0,
    waiting: 0,
    planned: 0,
    closed: 0
  }
  for (const entry of entries) {
    if (!matchesScope(entry, filter)) {
      continue
    }
    const { status } = entry.item
    if (isOpenBotItemStatus(status)) {
      counts.open += 1
      if (!isBotItemSnoozed(entry.item, now)) {
        counts[status] += 1
      }
    } else {
      counts.closed += 1
    }
  }
  return counts
}

/** Filters entries by status tab, machine, bot, and search query. */
export function filterBotTasks(
  entries: readonly BotTaskEntry[],
  filter: BotTasksFilterState,
  now: number
): BotTaskEntry[] {
  return entries.filter((entry) => {
    if (!matchesScope(entry, filter)) {
      return false
    }
    const { status } = entry.item
    switch (filter.status) {
      case 'open':
        return isOpenBotItemStatus(status)
      case 'closed':
        return !isOpenBotItemStatus(status)
      case 'needs_you':
      case 'working':
      case 'waiting':
      case 'planned':
        return status === filter.status && !isBotItemSnoozed(entry.item, now)
    }
  })
}

/** Groups filtered entries into display sections. */
export function groupBotTasks(
  entries: readonly BotTaskEntry[],
  now: number
): Record<BotTaskSectionId, BotTaskEntry[]> {
  const groups: Record<BotTaskSectionId, BotTaskEntry[]> = {
    needs_you: [],
    working: [],
    waiting: [],
    planned: [],
    snoozed: [],
    closed: []
  }
  for (const entry of entries) {
    const { status } = entry.item
    if (!isOpenBotItemStatus(status)) {
      groups.closed.push(entry)
    } else if (isBotItemSnoozed(entry.item, now)) {
      groups.snoozed.push(entry)
    } else {
      groups[status].push(entry)
    }
  }
  return groups
}

import {
  BOT_ITEM_GROUP_IDS,
  groupBotsItems,
  type BotItemGroupId
} from '../../../../src/shared/bots/bot-item-groups'
import type { BotItem } from '../../../../src/shared/bots/bot-items'
import type { MobileBotTarget } from './all-mobile-bot-targets'

export type BotTasksStatusFilter =
  | 'all_open'
  | 'needs_you'
  | 'working'
  | 'waiting'
  | 'planned'
  | 'closed'

export type BotTaskRowEntry = {
  compositeKey: string
  item: BotItem
  target: MobileBotTarget
  unseen: boolean
}

export type BotTasksFilterCriteria = {
  status: BotTasksStatusFilter
  botKey: string | null
  hostKey: string | null
  query: string
}

export function botTaskCompositeKey(hostKey: string, uid: string): string {
  return `${hostKey}\0${uid}`
}

export function matchesBotTaskSearch(
  item: BotItem,
  target: MobileBotTarget,
  rawQuery: string
): boolean {
  const needle = rawQuery.trim().toLowerCase()
  if (!needle) {
    return true
  }
  const numberToken = `#${item.number}`
  if (
    item.title.toLowerCase().includes(needle) ||
    numberToken.includes(needle) ||
    String(item.number).includes(needle) ||
    target.bot.name.toLowerCase().includes(needle) ||
    target.hostName.toLowerCase().includes(needle)
  ) {
    return true
  }
  if (item.wait?.text && item.wait.text.toLowerCase().includes(needle)) {
    return true
  }
  if (item.links?.some((link) => link.ref.toLowerCase().includes(needle))) {
    return true
  }
  return false
}

export function visibleGroupIdsForStatusFilter(
  status: BotTasksStatusFilter
): readonly BotItemGroupId[] {
  switch (status) {
    case 'all_open':
      return ['needs_you', 'working', 'waiting', 'planned', 'snoozed']
    case 'needs_you':
      return ['needs_you']
    case 'working':
      return ['working']
    case 'waiting':
      return ['waiting']
    case 'planned':
      return ['planned']
    case 'closed':
      return ['closed']
  }
}

export type GroupedBotTaskRows = Record<BotItemGroupId, BotTaskRowEntry[]>

/**
 * Filters and groups multi-machine bot items using Orca's canonical `groupBotsItems` order.
 * Keys every item by `${target.hostKey}\0${item.uid}` so items from different machines never collide.
 */
export function filterAndGroupBotTasks(params: {
  entries: readonly BotTaskRowEntry[]
  criteria: BotTasksFilterCriteria
  now: number
}): {
  groups: GroupedBotTaskRows
  visibleGroupIds: readonly BotItemGroupId[]
  totalShown: number
  needsYouCount: number
} {
  const { entries, criteria, now } = params

  // Count open Needs-you items across the bot/machine scope before applying the status pill.
  const scopeEntries = entries.filter((entry) => {
    if (criteria.botKey && entry.target.key !== criteria.botKey) {
      return false
    }
    if (criteria.hostKey && entry.target.hostKey !== criteria.hostKey) {
      return false
    }
    if (!matchesBotTaskSearch(entry.item, entry.target, criteria.query)) {
      return false
    }
    return true
  })

  // Group via `groupBotsItems` preserving each entry's unseen state for canonical ordering.
  const entryByComposite = new Map<string, BotTaskRowEntry>()
  const groupedItems = groupBotsItems(
    scopeEntries.map((entry) => {
      const syntheticUid = entry.compositeKey
      entryByComposite.set(syntheticUid, entry)
      return {
        items: [{ ...entry.item, uid: syntheticUid }],
        staleDays: null,
        seenEventId: entry.unseen ? '' : String(entry.item.othersLastEventId ?? '')
      }
    }),
    now
  )

  const groups: GroupedBotTaskRows = {
    needs_you: [],
    working: [],
    waiting: [],
    planned: [],
    snoozed: [],
    stale: [],
    closed: []
  }

  for (const id of BOT_ITEM_GROUP_IDS) {
    for (const synthetic of groupedItems[id]) {
      const original = entryByComposite.get(synthetic.uid)
      if (original) {
        groups[id].push(original)
      }
    }
  }

  const visibleGroupIds = visibleGroupIdsForStatusFilter(criteria.status)
  let totalShown = 0
  for (const id of visibleGroupIds) {
    totalShown += groups[id].length
  }

  return {
    groups,
    visibleGroupIds,
    totalShown,
    needsYouCount: groups.needs_you.length
  }
}

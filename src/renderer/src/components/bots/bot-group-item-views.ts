import { botItemsClosedInTimeOrder, groupBotsItems } from '../../../../shared/bots/bot-item-groups'
import type { BotItemsShownList } from './items/use-bot-items-shown-list'

type Member = {
  list: Pick<BotItemsShownList, 'shown' | 'staleDays' | 'closedEnded' | 'closedEndAt' | 'read'>
  seenEventId: string | null
}

/** A member's loaded Closed items as the filter shows them, and whether it has more pages. */
export function memberClosed(read: Member) {
  return {
    closed: read.list.shown.filter((item) => item.status === 'done' || item.status === 'canceled'),
    more: !read.list.closedEnded,
    endAt: read.list.closedEndAt ?? null
  }
}

export function projectBotGroupItemViews(
  shownReads: readonly Member[],
  now: number,
  needsYou: boolean
) {
  const grouped = groupBotsItems(
    shownReads.map((read) => ({
      items: read.list.shown,
      staleDays: read.list.staleDays,
      seenEventId: read.seenEventId ?? ''
    })),
    now
  )
  // Closed lists only what time order already settles across members; the rest waits for pages.
  const settled = new Set(
    botItemsClosedInTimeOrder(shownReads.map(memberClosed)).map((item) => item.uid)
  )
  const groups = { ...grouped, closed: grouped.closed.filter((item) => settled.has(item.uid)) }
  const closed = needsYou ? [] : shownReads
  const count = (status: 'done' | 'canceled'): number =>
    closed.reduce((sum, { list }) => sum + (list.read?.counts[status] ?? 0), 0)
  return {
    groups,
    boardGroups: grouped,
    counts: { done: count('done'), canceled: count('canceled') }
  }
}

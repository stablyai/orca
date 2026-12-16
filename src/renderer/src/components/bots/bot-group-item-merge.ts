import type { Bot } from '../../../../shared/bot-types'
import type { BotItem } from '../../../../shared/bots/bot-items'
import {
  botItemsNeedingOwner,
  groupBotsItems,
  botItemsClosedInTimeOrder,
  type BotClosedRows
} from '../../../../shared/bots/bot-item-groups'
import type { ClosedStep } from './items/bot-items-closed-pages'
import type { BotItemsShownList } from './items/use-bot-items-shown-list'

export type OwnedItem = { bot: Bot; item: BotItem }

// Reassignment can reach the new member before the old one drops the item.
export function newestGroupItems<T extends { bot: Bot }>(
  members: readonly T[],
  itemsOf: (member: T) => readonly BotItem[]
): Map<string, OwnedItem> {
  const byUid = new Map<string, OwnedItem>()
  for (const member of members) {
    for (const item of itemsOf(member)) {
      const kept = byUid.get(item.uid)
      if (!kept || kept.item.version < item.version) {
        byUid.set(item.uid, { bot: member.bot, item })
      }
    }
  }
  return byUid
}

type GroupRead = {
  bot: Bot
  needsYou: number
  seenEventId: string | null
  list: Pick<
    BotItemsShownList,
    'scoped' | 'shown' | 'items' | 'staleDays' | 'closedTotal' | 'closedEnded' | 'closedEnd'
  >
}

export function uniqueGroupReads<T extends GroupRead>(reads: readonly T[], now: number) {
  const owners = newestGroupItems(reads, (read) => read.list.items)
  const unique = reads.map((read) => {
    const { list } = read
    const owns = (item: BotItem) => {
      const kept = owners.get(item.uid)
      return kept?.item === item && kept.bot === read.bot
    }
    const dropped = list.items.filter((item) => !owns(item))
    if (!dropped.length) {
      return read
    }
    const closed = dropped.filter((item) => item.status === 'done' || item.status === 'canceled')
    return {
      ...read,
      // Everywhere uses the host's independent badge, which may already exclude these rows.
      needsYou: list.scoped
        ? read.needsYou - botItemsNeedingOwner(dropped, list.staleDays, now)
        : read.needsYou,
      list: {
        ...list,
        items: list.items.filter(owns),
        shown: list.shown.filter(owns),
        closedTotal: Math.max(0, list.closedTotal - closed.length)
      }
    }
  })
  return { reads: unique, owners }
}

/** A member's loaded Closed items as the filter shows them, and whether it has more pages. */
export function memberClosed(read: GroupRead): BotClosedRows {
  return {
    closed: read.list.shown.filter((item) => item.status === 'done' || item.status === 'canceled'),
    more: !read.list.closedEnded,
    end: read.list.closedEnd ?? null
  }
}

export function groupMemberItems(
  shownReads: readonly (GroupRead & { scopeKey: string })[],
  now: number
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
  const closed: BotItem[] = []
  const waitingClosed = new Set<string>()
  for (const item of grouped.closed) {
    if (settled.has(item.uid)) {
      closed.push(item)
    } else {
      waitingClosed.add(item.uid)
    }
  }
  const closedForStep = (step: ClosedStep) => {
    const pages = shownReads.filter((read) => step.includes(read.scopeKey)).map(memberClosed)
    return { items: botItemsClosedInTimeOrder(pages), more: pages.some((page) => page.more) }
  }
  return { groups: { ...grouped, closed }, waitingClosed, closedForStep }
}

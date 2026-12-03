// Read, unread and clear for bot items in Activity, over this device's per-item marks and the bot host's
// per-bot seen cursor. Everything compares event ids, so no clock is involved.
import type { BotRef } from '@/lib/bot-hosts'
import { parseBotItemEventId, type BotItem } from '../../../../../shared/bots/bot-items'
import {
  botItemActivityMarkBotKey,
  botItemActivityMarkKey,
  botItemActivityMarkPrefix,
  type BotItemActivityMark
} from '../../../../../shared/bots/bot-item-activity-marks'

export type BotItemActivityMarks = Readonly<Record<string, BotItemActivityMark>>

export const botItemOthersLast = (item: Pick<BotItem, 'othersLastEventId'>): number =>
  parseBotItemEventId(item.othersLastEventId) ?? 0

export function botItemMarkKey(bot: BotRef, item: Pick<BotItem, 'uid'>): string {
  return botItemActivityMarkKey(bot.hostId, bot.id, item.uid)
}

export function readBotItemMark(
  marks: BotItemActivityMarks,
  bot: BotRef,
  item: Pick<BotItem, 'uid'>
): BotItemActivityMark | undefined {
  return marks[botItemMarkKey(bot, item)]
}

/** Cleared until someone else moves the item past the event it was cleared at. */
export function isBotItemCleared(mark: BotItemActivityMark | undefined, item: BotItem): boolean {
  return mark?.cleared !== undefined && botItemOthersLast(item) <= mark.cleared
}

/**
 * Unread when someone else moved it after both the bot's seen cursor and your own read of this item, or when you
 * re-marked its latest event unread. `seen` null is a host too old to keep a cursor: every item is a to-do.
 */
export function isBotItemUnread(
  item: BotItem,
  seen: number | null,
  mark: BotItemActivityMark | undefined
): boolean {
  if (seen === null) {
    return true
  }
  const othersLast = botItemOthersLast(item)
  if (othersLast > 0 && mark?.unread === othersLast) {
    return true
  }
  return othersLast > seen && othersLast > (mark?.seen ?? 0)
}

/** The mark after reading the item's latest event; also drops a manual unread. */
export function readBotItemMarkPatch(
  mark: BotItemActivityMark | undefined,
  item: BotItem
): BotItemActivityMark | null {
  const othersLast = botItemOthersLast(item)
  const { unread, ...rest } = mark ?? {}
  const next = othersLast > (rest.seen ?? 0) ? { ...rest, seen: othersLast } : rest
  // A manual unread on an event newer than the row read (another window's, on a list this one hasn't read) stays.
  const kept = unread !== undefined && unread > othersLast ? { ...next, unread } : next
  return Object.keys(kept).length > 0 ? kept : null
}

export function unreadBotItemMarkPatch(
  mark: BotItemActivityMark | undefined,
  item: BotItem
): BotItemActivityMark | null {
  const othersLast = botItemOthersLast(item)
  return othersLast > 0 ? { ...mark, unread: othersLast } : (mark ?? null)
}

/** Clearing also drops a manual unread: a hidden row must not keep the bell lit. */
export function clearBotItemMarkPatch(
  mark: BotItemActivityMark | undefined,
  item: BotItem
): BotItemActivityMark {
  const { unread: _unread, ...rest } = mark ?? {}
  return { ...rest, cleared: Math.max(rest.cleared ?? 0, botItemOthersLast(item)) }
}

// A mark key is `hostId\0botId\0uid`; its bot is the `botRefKey` before the last separator.
/** The counted bots (by `botRefKey`) with an item re-marked unread, as the dot's bot signal counts them. */
export function botsWithItemMarkedUnread(
  marks: BotItemActivityMarks,
  countedBotKeys: ReadonlySet<string>
): string[] {
  const bots = new Set<string>()
  if (countedBotKeys.size === 0) {
    return []
  }
  for (const key in marks) {
    if (marks[key].unread === undefined) {
      continue
    }
    const botKey = botItemActivityMarkBotKey(key)
    if (countedBotKeys.has(botKey)) {
      bots.add(botKey)
    }
  }
  return [...bots]
}

/** The newest event a list read is known to cover: its cursor and every event it shows came before the read. */
export function botItemsKnownUpTo(read: {
  items: readonly Pick<BotItem, 'lastEventId'>[]
  seenEventId: string
}): number {
  let upTo = parseBotItemEventId(read.seenEventId) ?? 0
  for (const item of read.items) {
    upTo = Math.max(upTo, parseBotItemEventId(item.lastEventId) ?? 0)
  }
  return upTo
}

/** The newest event a mark names. */
function botItemMarkNewest(mark: BotItemActivityMark): number {
  return Math.max(mark.seen ?? 0, mark.cleared ?? 0, mark.unread ?? 0)
}

/**
 * Drops marks for items that left Needs you, manual unread overrides superseded by newer events or on an item
 * not listed (snoozed or stale: it has no row to show, so it must not light the dot), and `seen`-only marks the
 * bot's cursor already covers. A snoozed or stale item keeps its other marks until it leaves Needs you. A mark on
 * an item the list lacks stays while it names an event newer than the list knows (`view.knownUpTo`): another device
 * marked an item this list was read too early to hold, and dropping it would delete that mark on the host too.
 */
export function pruneBotItemMarksPatch(
  marks: BotItemActivityMarks,
  bot: BotRef,
  /** The bot's items still in Needs you, listed or not. */
  liveItems: readonly Pick<BotItem, 'uid' | 'othersLastEventId'>[],
  /** This bot's mark keys, from `botItemMarkKeysByBot`; found by scanning every mark when omitted. */
  botKeys?: readonly string[],
  /** The items listed, the cursor they're told against (null: an older host) and the newest event the list is
   *  known to hold (omitted: any); omitted, all are listed. */
  view?: { listed: readonly Pick<BotItem, 'uid'>[]; seen: number | null; knownUpTo?: number }
): Record<string, BotItemActivityMark | null> | null {
  const prefix = botItemActivityMarkPrefix(bot.hostId, bot.id)
  const live = new Map(
    liveItems.map((item) => [botItemMarkKey(bot, item), botItemOthersLast(item)])
  )
  const listed = view ? new Set(view.listed.map((item) => botItemMarkKey(bot, item))) : null
  let patch: Record<string, BotItemActivityMark | null> | null = null
  for (const key of botKeys ?? Object.keys(marks).filter((key) => key.startsWith(prefix))) {
    const othersLast = live.get(key)
    const mark = marks[key]
    if (othersLast === undefined) {
      if (view?.knownUpTo !== undefined && botItemMarkNewest(mark) > view.knownUpTo) {
        continue
      }
      patch ??= {}
      patch[key] = null
      continue
    }
    let next = mark
    if (mark.unread !== undefined && (othersLast > mark.unread || (listed && !listed.has(key)))) {
      const { unread: _unread, ...rest } = mark
      next = rest
    }
    // Unread is `othersLast > seen && othersLast > mark.seen`: a mark.seen at or below the cursor decides nothing.
    if (
      next.cleared === undefined &&
      next.unread === undefined &&
      view?.seen != null &&
      (next.seen ?? 0) <= view.seen
    ) {
      next = {}
    }
    if (next !== mark) {
      patch ??= {}
      patch[key] = Object.keys(next).length > 0 ? next : null
    }
  }
  return patch
}

// Read, unread and clear for bot items in Activity, over this device's per-item marks and the bot host's
// per-bot seen cursor. Everything compares event ids, so no clock is involved.
import type { BotRef } from '@/lib/bot-hosts'
import { parseBotItemEventId, type BotItem } from '../../../../../shared/bots/bot-items'
import {
  botItemActivityMarkKey,
  botItemActivityMarkPrefix,
  type BotItemActivityMark
} from '../../../../../shared/bots/bot-item-activity-marks'

export type BotItemActivityMarks = Readonly<Record<string, BotItemActivityMark>>

export const botItemOthersLast = (item: BotItem): number =>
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
  const { unread: _unread, ...rest } = mark ?? {}
  const next = othersLast > (rest.seen ?? 0) ? { ...rest, seen: othersLast } : rest
  return Object.keys(next).length > 0 ? next : null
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

/** Whether any item is re-marked unread; marks live only while their item is in Needs you. */
export function hasBotItemMarkedUnread(marks: BotItemActivityMarks): boolean {
  for (const key in marks) {
    if (marks[key].unread !== undefined) {
      return true
    }
  }
  return false
}

/** Deletes the bot's marks for items that left Needs you, so marks live only as long as their rows can. */
export function pruneBotItemMarksPatch(
  marks: BotItemActivityMarks,
  bot: BotRef,
  liveItems: readonly Pick<BotItem, 'uid'>[]
): Record<string, null> | null {
  const prefix = botItemActivityMarkPrefix(bot.hostId, bot.id)
  const live = new Set(liveItems.map((item) => botItemMarkKey(bot, item)))
  let patch: Record<string, null> | null = null
  for (const key of Object.keys(marks)) {
    if (key.startsWith(prefix) && !live.has(key)) {
      patch ??= {}
      patch[key] = null
    }
  }
  return patch
}

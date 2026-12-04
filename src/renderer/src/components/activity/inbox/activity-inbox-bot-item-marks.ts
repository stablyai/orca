// Read, unread and clear for bot items in Activity, over this device's per-item marks and the bot host's
// per-bot seen cursor. Everything compares event ids, so no clock is involved.
import type { BotRef } from '@/lib/bot-hosts'
import {
  isBotItemMarkHostAuthority,
  readBotItemMarkForBot,
  readBotItemMarksForBot
} from '@/lib/bot-item-marks-for-bot'
import { parseBotItemEventId, type BotItem } from '../../../../../shared/bots/bot-items'
import {
  botItemActivityMarkBotKey,
  botItemActivityMarkKey,
  botItemActivityMarkPrefix,
  prunedBotItemActivityMark,
  type BotItemActivityMark
} from '../../../../../shared/bots/bot-item-activity-marks'
import { normalizeExecutionHostId } from '../../../../../shared/execution-host/execution-host'

export type BotItemActivityMarks = Readonly<Record<string, BotItemActivityMark>>

export const botItemOthersLast = (item: Pick<BotItem, 'othersLastEventId'>): number =>
  parseBotItemEventId(item.othersLastEventId) ?? 0

export function botItemMarkKey(bot: BotRef, item: Pick<BotItem, 'uid'>): string {
  return botItemActivityMarkKey(bot.hostId, bot.id, item.uid)
}

/** The item's mark as it decides its row: its host's record on a watermark host (`marks` is then only a display
 *  cache), else this window's `marks`. */
export function readBotItemMark(
  marks: BotItemActivityMarks,
  bot: BotRef,
  item: Pick<BotItem, 'uid'>
): BotItemActivityMark | undefined {
  return isBotItemMarkHostAuthority(bot.hostId)
    ? readBotItemMarkForBot(bot, item.uid)
    : marks[botItemMarkKey(bot, item)]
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
  // A watermark host's bot reads its own record (at most 500 marks), never the store, which may have evicted them.
  const hosted = new Set<string>()
  for (const botKey of countedBotKeys) {
    const split = botKey.indexOf('\u0000')
    const hostId = normalizeExecutionHostId(botKey.slice(0, split))
    if (!hostId || !isBotItemMarkHostAuthority(hostId)) {
      continue
    }
    hosted.add(botKey)
    const own = readBotItemMarksForBot({ hostId, id: botKey.slice(split + 1) })
    for (const uid in own) {
      if (own[uid].unread !== undefined) {
        bots.add(botKey)
        break
      }
    }
  }
  for (const key in marks) {
    if (marks[key].unread === undefined) {
      continue
    }
    const botKey = botItemActivityMarkBotKey(key)
    if (countedBotKeys.has(botKey) && !hosted.has(botKey)) {
      bots.add(botKey)
    }
  }
  return [...bots]
}

/**
 * Drops marks for items that left Needs you, manual unread overrides superseded by newer events or on an item
 * not listed (snoozed or stale: it has no row to show, so it must not light the dot), and `seen`-only marks the
 * bot's cursor already covers. A snoozed or stale item keeps its other marks until it leaves Needs you.
 */
export function pruneBotItemMarksPatch(
  marks: BotItemActivityMarks,
  bot: BotRef,
  /** The bot's items still in Needs you, listed or not. */
  liveItems: readonly Pick<BotItem, 'uid' | 'othersLastEventId'>[],
  /** This bot's mark keys, from `botItemMarkKeysByBot`; found by scanning every mark when omitted. */
  botKeys?: readonly string[],
  /** The items listed and the cursor they're told against (null: an older host); omitted, all are listed. */
  view?: { listed: readonly Pick<BotItem, 'uid'>[]; seen: number | null }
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
    const facts =
      othersLast === undefined ? null : { othersLast, listed: !listed || listed.has(key) }
    const next = prunedBotItemActivityMark(mark, facts, view?.seen ?? null)
    if (next !== mark) {
      patch ??= {}
      patch[key] = next
    }
  }
  return patch
}

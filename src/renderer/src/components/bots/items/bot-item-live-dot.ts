// A live Needs you row's dot on Home, read the way Activity reads it: by the bot's cursor as it moves (the host's
// list, the item list's own mark, and this window's replies) and its per-item marks with this window's sends over
// them, so an item read in Activity, in its view or on another device clears its row at once. Rows keep their
// place: Home sorts by the seen mark the list opened with, and every other row's dot keeps it too. A Mark all read
// on its way reads what it covers here as in Activity, so the dots go out with Activity's rows and come back with them.
import { useMemo, useSyncExternalStore } from 'react'
import { recomputeOn } from '@/lib/recompute-on'
import { botRefKey } from '@/lib/bot-hosts'
import {
  isBotItemReadByReadAll,
  readBotItemReadAllVersion,
  subscribeBotItemReadAll
} from '@/lib/bot-item-read-all-overlay'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import {
  readBotItemsSeen,
  readBotItemsSeenVersion,
  subscribeBotItemsSeen
} from '@/lib/bot-items-seen'
import {
  isBotItemMarkHostAuthority,
  readBotItemMarksForBot,
  useBotItemMarkOverlayVersion
} from '@/lib/bot-item-marks-for-bot'
import type { Bot } from '../../../../../shared/bot-types'
import { ownBotItemMark } from '../../../../../shared/bots/bot-item-activity-marks'
import { isBotItemMarkUnread } from '../../../../../shared/bots/bot-item-read-state'
import { parseBotItemEventId, type BotItem } from '../../../../../shared/bots/bot-items'

export type BotItemLiveDot = (item: Pick<BotItem, 'uid' | 'othersLastEventId'>) => boolean

/**
 * Whether each of the bot's live Needs you rows is unread now; null for a host that doesn't keep its cursor below
 * the oldest unread item (opening its list still reads every item), whose rows keep the mark they opened with.
 * `listSeen`: the item list read's own mark.
 */
export function botItemLiveDot(
  bot: Pick<Bot, 'id' | 'hostId' | 'itemsSeen'>,
  listSeen: string | null | undefined
): BotItemLiveDot | null {
  if (!isBotItemMarkHostAuthority(bot.hostId)) {
    return null
  }
  const marks = readBotItemMarksForBot(bot)
  const cursor = Math.max(readBotItemsSeen(bot), parseBotItemEventId(listSeen ?? '') ?? 0)
  const botKey = botRefKey(bot)
  return (item) => {
    const ol = parseBotItemEventId(item.othersLastEventId) ?? 0
    return (
      isBotItemMarkUnread(ol, cursor, ownBotItemMark(marks, item.uid)) &&
      !isBotItemReadByReadAll(botKey, item.uid, ol)
    )
  }
}

/** One value that moves whenever a live dot may: the catalog, the cursor store, this window's sends, or a Mark all
 *  read starting or ending. */
export function useBotItemLiveDotVersion(): unknown {
  const bots = useSyncExternalStore(subscribeToBotChanges, readBots)
  const seen = useSyncExternalStore(subscribeBotItemsSeen, readBotItemsSeenVersion)
  const sends = useBotItemMarkOverlayVersion()
  const readAll = useSyncExternalStore(subscribeBotItemReadAll, readBotItemReadAllVersion)
  return useMemo(
    () => recomputeOn([bots, seen, sends, readAll], () => ({})),
    [bots, seen, sends, readAll]
  )
}

/** `botItemLiveDot`, again whenever it may change. */
export function useBotItemLiveDot(
  bot: Pick<Bot, 'id' | 'hostId' | 'itemsSeen'> | null,
  listSeen: string | null | undefined
): BotItemLiveDot | null {
  const version = useBotItemLiveDotVersion()
  return useMemo(
    () => recomputeOn([version], () => (bot ? botItemLiveDot(bot, listSeen) : null)),
    [bot, listSeen, version]
  )
}

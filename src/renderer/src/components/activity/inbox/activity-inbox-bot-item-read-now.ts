// Whether an inbox item row is read now, and which rows Mark all read covers at the click: both by the item's mark
// and its bot's cursor, under any Mark all read on its way.
import { botRefKey } from '@/lib/bot-hosts'
import { isBotItemReadByReadAll } from '@/lib/bot-item-read-all-overlay'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { BotItemActivityMark } from '../../../../../shared/bots/bot-item-activity-marks'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { BotItemsNeedingYou } from './ActivityInboxBotRows'
import type { BotItemsByBot, ItemEntry } from './activity-inbox-bot-item-reads'
import {
  botItemOthersLast,
  isBotItemUnread,
  readBotItemMark,
  type BotItemActivityMarks
} from './activity-inbox-bot-item-marks'

/** Whether the inbox reads the item as read now: by its mark and the bot's cursor, or under a Mark all read on its
 *  way, which reads what it covers until the host answers. */
export function isBotItemReadNow(
  botKey: string,
  item: BotItem,
  seen: BotItemsNeedingYou['seen'],
  mark: BotItemActivityMark | undefined,
  todo: boolean
): boolean {
  return (
    !isBotItemUnread(item, seen, mark) ||
    (!todo && isBotItemReadByReadAll(botKey, item.uid, botItemOthersLast(item)))
  )
}

/**
 * The item rows Mark all read covers as things stand at the click, not as last drawn: unread, not gone, not a
 * to-do. A held call's rows that were just let go count again, so Try again sends them.
 */
export function unreadBotItemEntriesNow(
  entries: readonly ActivityInboxEntry[],
  itemsByBot: BotItemsByBot,
  marks: BotItemActivityMarks
): ItemEntry[] {
  return entries.filter((entry): entry is ItemEntry => {
    if (entry.kind !== 'item' || entry.gone || entry.todo) {
      return false
    }
    const botKey = botRefKey(entry.bot)
    const state = itemsByBot.get(botKey)
    // A row whose bot's list went away keeps how it was drawn.
    if (!state) {
      return !entry.read
    }
    const mark = readBotItemMark(marks, entry.bot, entry.item)
    return !isBotItemReadNow(botKey, entry.item, state.seen, mark, false)
  })
}

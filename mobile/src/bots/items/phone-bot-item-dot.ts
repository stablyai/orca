// A live Needs you row's dot on the phone, read the way Activity reads it: by the bot's cursor as it moves (the
// host's list, the item list's own mark, and this phone's last reply) and its per-item marks with this phone's
// sends over them, so a read made here clears its row at once. Every other row keeps the seen mark it opened with.
import { useMemo } from 'react'
import { ownBotItemMark } from '../../../../src/shared/bots/bot-item-activity-marks'
import { isBotItemMarkUnread } from '../../../../src/shared/bots/bot-item-read-state'
import { parseBotItemEventId, type BotItem } from '../../../../src/shared/bots/bot-items'
import { recomputeOn } from '../../hooks/recompute-on'
import { readHostBotsEntry } from '../host-bot-store'
import type { PhoneBot } from '../host-bots-operations'
import {
  readPhoneBotItemMarks,
  readPhoneBotItemsSeen,
  usePhoneBotItemMarksVersion
} from './phone-bot-item-marks'

export type PhoneBotItemDot = (item: Pick<BotItem, 'uid' | 'othersLastEventId'>) => boolean

/**
 * Whether each of the bot's live Needs you rows is unread now; null for a host that doesn't keep its cursor below
 * the oldest unread item (opening its list still reads every item, even when it keeps per-item marks), whose rows
 * keep the seen mark they opened with, as on the desktop. `listSeen`: the item list read's own mark.
 */
export function phoneBotItemDot(
  hostKey: string,
  bot: Pick<PhoneBot, 'id' | 'itemsSeen' | 'itemActivityMarks'>,
  listSeen: string | undefined
): PhoneBotItemDot | null {
  if (readHostBotsEntry(hostKey)?.itemsWatermark !== true) {
    return null
  }
  const marks = readPhoneBotItemMarks(hostKey, bot)
  if (marks === undefined) {
    return null
  }
  const cursor = Math.max(
    readPhoneBotItemsSeen(hostKey, bot),
    parseBotItemEventId(listSeen ?? '') ?? 0
  )
  return (item) =>
    isBotItemMarkUnread(
      parseBotItemEventId(item.othersLastEventId) ?? 0,
      cursor,
      ownBotItemMark(marks, item.uid)
    )
}

/** `phoneBotItemDot`, again whenever this phone sends a mark or takes a reply. */
export function usePhoneBotItemDot(
  hostKey: string,
  bot: Pick<PhoneBot, 'id' | 'itemsSeen' | 'itemActivityMarks'>,
  listSeen: string | undefined
): PhoneBotItemDot | null {
  const version = usePhoneBotItemMarksVersion()
  return useMemo(
    () => recomputeOn([version], () => phoneBotItemDot(hostKey, bot, listSeen)),
    [hostKey, bot, listSeen, version]
  )
}

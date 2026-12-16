// The "new since you last looked" mark an Items list opens with, and the tab marking itself opened.
import { useEffect, useRef, useState } from 'react'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import { noteBotItemsSeen, readBotItemsSeen } from '@/lib/bot-items-seen'
import type { Bot } from '../../../../../shared/bot-types'
import { botItemEventId, parseBotItemEventId } from '../../../../../shared/bots/bot-items'
import { BoundedMap } from '../../../../../shared/collections/bounded-map'
import {
  KEPT_COMPACT_ITEM_LISTS,
  openedMarkByRead,
  type BotItemsOpenedMark
} from './bot-items-kept-cache'
import type { BotItemsRead } from './use-bot-items'

/** Each bot's mark as this window's last open moved it: a kept read from before that open is older. */
const openedMarks = new BoundedMap<string, BotItemsOpenedMark>({
  maxEntries: KEPT_COMPACT_ITEM_LISTS
})

function laterMark(read: string | null, opened: string | undefined): string | null {
  if (read === null || opened === undefined) {
    return read
  }
  return (parseBotItemEventId(opened) ?? 0) > (parseBotItemEventId(read) ?? 0) ? opened : read
}

/** The seen mark as the list opened, without moving it: rows changed since keep their dot while it
 *  stays open. It is the first read's after opening, which knows a move on another device; until that
 *  lands, the kept list shows with the newest mark this window knows. A group's list reads its members'
 *  marks this way; only a bot's own tab moves them. */
export function useBotItemsSeenMark(
  bot: Pick<Bot, 'id' | 'hostId' | 'itemsSeen'>,
  read: BotItemsRead | null,
  landed: boolean
): string | null {
  const [atOpen, setAtOpen] = useState<string | null>(null)
  const seen = read?.seenEventId ?? null
  if (atOpen === null && seen !== null && landed) {
    // A read another surface kept open may predate a cursor move that sent no items notice.
    const known = readBotItemsSeen(bot)
    setAtOpen(laterMark(seen, known > 0 ? botItemEventId(known) : undefined))
  }
  const kept = read ? openedMarkByRead.get(read) : undefined
  const latest = openedMarks.peek(botRefKey(bot)) ?? kept
  return atOpen ?? (landed ? null : laterMark(seen, latest?.eventId))
}

/** Marks the bot's Items list opened once this open's first read has landed and the list itself is shown:
 *  a kept list or opening straight into one item never marks the bot's other unseen items seen. */
export function useMarkBotItemsOpened(
  bot: Bot,
  read: BotItemsRead | null,
  landed: boolean,
  listVisible = true
): void {
  const sent = useRef(false)
  const { hostId, id } = bot
  useEffect(() => {
    if (!read || read.seenEventId == null || !landed || !listVisible) {
      return
    }
    const key = botRefKey({ hostId, id })
    const mark = openedMarks.peek(key) ?? openedMarkByRead.get(read) ?? {}
    openedMarks.set(key, mark)
    openedMarkByRead.set(read, mark)
    if (sent.current) {
      return
    }
    sent.current = true
    void callBotRpc<{ seenEventId?: string }>({ hostId }, 'bots.items.owner.opened', { botId: id })
      .then((result) => {
        if (result?.seenEventId) {
          // The Activity dot reads the same mark: it clears now, not at the bot list's next read.
          noteBotItemsSeen({ hostId, id }, result.seenEventId)
          // Overlapping opens can reply out of order: keep the newest mark.
          mark.eventId = laterMark(result.seenEventId, mark.eventId) ?? result.seenEventId
        }
      })
      .catch((error: unknown) => console.warn('[bots] items: marking the tab opened failed', error))
  }, [hostId, id, read, landed, listVisible])
}

/** The seen mark as the tab opened (`useBotItemsSeenMark`) plus marking the list opened when shown. */
export function useBotItemsSeenAtOpen(
  bot: Bot,
  read: BotItemsRead | null,
  landed: boolean,
  listVisible = true
): string | null {
  const atOpen = useBotItemsSeenMark(bot, read, landed)
  useMarkBotItemsOpened(bot, read, landed, listVisible)
  return atOpen
}

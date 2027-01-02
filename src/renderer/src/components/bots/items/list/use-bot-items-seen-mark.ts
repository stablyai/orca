// The "new since you last looked" mark an Items list opens with, and the tab marking itself opened.
import { useEffect, useRef, useState } from 'react'
import { botRefKey, callBotRpc } from '@/lib/bot-hosts'
import { noteBotItemsSeen, readBotItemsSeen } from '@/lib/bot-items-seen'
import type { Bot } from '../../../../../../shared/bot-types'
import {
  botItemEventId,
  parseBotItemEventId,
  type BotItem
} from '../../../../../../shared/bots/items/bot-items'
import { openedMarks, openedMarkByRead, sharedBotItemsOpenedMark } from './bot-items-kept-cache'
import type { BotItemsRead } from './use-bot-items'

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
/** Seen mark for one item: the list's mark, or the item's own latest event when the owner already
 *  opened it during this panel visit so its dot clears on Back while other unseen items keep theirs. */
export function botItemSeenMark(
  seenEventId: string,
  item: Pick<BotItem, 'uid'>,
  openedItemSeen?: ReadonlyMap<string, string>
): string {
  const opened = openedItemSeen?.get(item.uid)
  if (opened === undefined) {
    return seenEventId
  }
  return laterMark(seenEventId, opened) ?? seenEventId
}

/** Tracks the latest event each opened item had while viewed in this panel visit, so returning to
 *  the list clears that item's unseen dot without hiding unopened items or newer activity. */
export function useOpenedBotItemsSeen(
  openItem: Pick<BotItem, 'uid' | 'othersLastEventId'> | undefined
): ReadonlyMap<string, string> {
  const [seenByUid, setSeenByUid] = useState<ReadonlyMap<string, string>>(() => new Map())
  const uid = openItem?.uid
  const othersLastEventId = openItem?.othersLastEventId
  useEffect(() => {
    if (!uid || !othersLastEventId) {
      return
    }
    setSeenByUid((previous) => {
      const current = previous.get(uid)
      const next = laterMark(current ?? null, othersLastEventId) ?? othersLastEventId
      if (current === next) {
        return previous
      }
      const updated = new Map(previous)
      updated.set(uid, next)
      return updated
    })
  }, [uid, othersLastEventId])
  return seenByUid
}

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
    const mark = sharedBotItemsOpenedMark(key, read)
    openedMarks.set(key, mark)
    openedMarkByRead.set(read, mark)
    if (sent.current) {
      return
    }
    sent.current = true
    void callBotRpc({ hostId }, 'bots.items.owner.opened', { botId: id })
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

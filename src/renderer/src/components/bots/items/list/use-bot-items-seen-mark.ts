// The "new since you last looked" mark an Items list opens with, and the tab marking itself opened.
import { useEffect, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  botItemMarkKey,
  botItemReadThrough
} from '@/components/activity/inbox/activity-inbox-bot-item-marks'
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

type ItemReading = {
  uid: string
  readThrough?: number
  onActivityShown: (eventId: string) => void
}

/** Keep the opening snapshot stable while recording only events actually shown for the next visit. */
export function useBotItemReading(
  bot: Bot,
  seenAtOpen: string | null
): {
  reading: ItemReading | null
  beginReading: (item: BotItem | null) => void
} {
  const [reading, setReading] = useState<ItemReading | null>(null)
  const viewed = useRef(new Map<string, number>())
  const consumed = useRef(new Map<string, number>())
  // A clear followed by a new manual unread can target the very same event. Hydration alone
  // can replace mark objects, so watch the value, not object identity.
  useEffect(
    () =>
      subscribeAppStoreKeys(['botItemActivityMarks'], () => {
        const marks = useAppStore.getState().botItemActivityMarks
        for (const [key, event] of consumed.current) {
          if (marks[key]?.unread !== event) {
            consumed.current.delete(key)
          }
        }
      }),
    []
  )

  const beginReading = (item: BotItem | null): void => {
    if (!item || seenAtOpen === null) {
      setReading(null)
      return
    }
    const initial = parseBotItemEventId(seenAtOpen)
    const key = botItemMarkKey(bot, item)
    const last = viewed.current.get(key)
    const seen =
      initial !== null && last !== undefined
        ? Math.max(initial, last, readBotItemsSeen(bot))
        : initial
    const mark = useAppStore.getState().botItemActivityMarks[key]
    const unread = mark?.unread
    const wasConsumed = unread !== undefined && consumed.current.get(key) === unread
    const readThrough = botItemReadThrough(item, seen, wasConsumed ? { seen: mark?.seen } : mark)
    let pendingUnread = wasConsumed ? undefined : unread
    setReading({
      uid: item.uid,
      readThrough,
      onActivityShown: (eventId) => {
        const event = parseBotItemEventId(eventId)
        if (event === null) {
          return
        }
        viewed.current.set(key, Math.max(viewed.current.get(key) ?? 0, event))
        if (pendingUnread && event >= pendingUnread) {
          consumed.current.set(key, pendingUnread)
          pendingUnread = undefined
        }
      }
    })
  }
  return { reading, beginReading }
}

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

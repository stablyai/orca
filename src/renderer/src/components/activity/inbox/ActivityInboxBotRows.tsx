// The bot side of the inbox: which bots have items new to you, those items, and pending access requests.
import { recomputeOn } from '@/lib/recompute-on'
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  readBotNeedsYouOthersLast,
  readBots,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import type { HostAccessRequest } from '@/lib/bot-access-requests'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { readBotItemSeen, readBotItemsSeen } from '@/lib/bot-items-seen'
import { useBotItems } from '@/components/bots/items/use-bot-items'
import { BotItemsReadFailed } from '@/components/bots/items/BotItemsReadFailed'
import { useAppStore } from '@/store'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { useBotItemsSeenMark } from '@/components/bots/items/use-bot-items-seen-mark'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotChangeKind } from '../../../../../shared/bots/bot-change-scope'
import { parseBotItemEventId, type BotItem } from '../../../../../shared/bots/bot-items'
import {
  botItemGroupOf,
  botItemStaleDays,
  botItemsNeedingOwnerByBot
} from '../../../../../shared/bots/bot-item-groups'
import {
  botHasNewNeedingYou,
  readActivityInboxBots,
  subscribeToBotsAndSeen,
  type ActivityInboxBot
} from './activity-inbox'
import { useLiveAccessRequests } from './use-live-access-requests'

// Inbox rows show Needs you items only, never worker badges, so worker notices do not need item re-reads.
const INBOX_ITEMS_KINDS: readonly BotChangeKind[] = ['items']
const MAX_TIMER_MS = 2 ** 31 - 1

// A primitive key, so the external-store snapshot is stable between notifications.
function readBotsNeedingYouKey(): string {
  return readActivityInboxBots(selectBotsEnabled(useAppStore.getState()))
    .map(
      ({ bot, count }) => `${botRefKey(bot)}\u0000${count}\u0000${Number(botHasNewNeedingYou(bot))}`
    )
    .join('\u0001')
}

export type ActivityInboxBotSources = {
  /** Bots with something new to you in Needs you since Activity opened; only these have their items read. */
  bots: ActivityInboxBot[]
  requests: readonly HostAccessRequest[]
}

const NO_REQUESTS: readonly HostAccessRequest[] = []

/** From what the renderer already holds (no fetch): the bots to read items for, and access requests. */
export function useActivityInboxBotSources(): ActivityInboxBotSources {
  const botsEnabled = useAppStore(selectBotsEnabled)
  const botsKey = useSyncExternalStore(subscribeToBotsAndSeen, readBotsNeedingYouKey)
  // The bot list's identity too, so a renamed bot or a changed itemsStale reaches the rows.
  const allBots = useSyncExternalStore(subscribeToBotChanges, readBots)
  // A bot stays read for this visit once it had something new, so opening its last item keeps the opened
  // row visible until you open another row or leave Activity.
  const [shown, setShown] = useState<Set<string>>(() => new Set())
  const candidates = useMemo(
    () => recomputeOn([botsKey, allBots], () => readActivityInboxBots(botsEnabled)),
    [botsEnabled, botsKey, allBots]
  )
  useEffect(() => {
    setShown((previous) => {
      const next = new Set(previous)
      for (const { bot } of candidates) {
        if (botHasNewNeedingYou(bot)) {
          next.add(botRefKey(bot))
        }
      }
      return next.size === previous.size ? previous : next
    })
  }, [candidates])
  const bots = candidates.filter(({ bot }) => shown.has(botRefKey(bot)) || botHasNewNeedingYou(bot))
  const requests = useLiveAccessRequests()
  return { bots, requests: botsEnabled ? requests : NO_REQUESTS }
}

/**
 * A bot's items in Needs you, as its Items tab groups them, and the seen mark they're told against: the bot's as
 * this visit opened, or null when its host is too old to keep one (every item is a to-do). `items` is null until
 * its list has been read.
 */
export type BotItemsNeedingYou = { items: BotItem[] | null; seen: number | null }

/** Whether a listed item is new to you: someone else moved it after both the bot's and this item's seen mark. */
export function isNewToYou(bot: BotRef, item: BotItem, seen: number | null): boolean {
  if (seen === null) {
    return true
  }
  const othersLast = parseBotItemEventId(item.othersLastEventId) ?? 0
  return othersLast > seen && othersLast > readBotItemSeen(bot, item.uid)
}

/**
 * Reads one bot's items while Activity is open, through the same shared read as its Items tab (one read per
 * bot, re-read on item notices only), and reports those in Needs you. A failed read offers Retry.
 */
export const ActivityInboxBotItemsReader = React.memo(function ActivityInboxBotItemsReader({
  bot,
  onItems
}: {
  bot: Bot
  onItems: (key: string, value: BotItemsNeedingYou | undefined) => void
}): React.JSX.Element | null {
  const { read, state, landed, retry } = useBotItems(bot, INBOX_ITEMS_KINDS)
  const key = botRefKey(bot)
  const staleDays = botItemStaleDays(bot.itemsStale)
  // The list read's mark, held as this visit opened.
  const mark = useBotItemsSeenMark(bot, read, landed)
  // A host too old to say what is new to you lists every item as a to-do, as the dot reads it.
  const todo = useSyncExternalStore(
    subscribeToBotChanges,
    () => readBotNeedsYouOthersLast(bot) === null
  )
  // Until this visit's read lands the mark is a kept list's, older than what you've seen since: the bot's own
  // (and this window's last move) is newer.
  const kept = parseBotItemEventId(mark ?? '') ?? 0
  const seen = todo ? null : landed ? kept : Math.max(kept, readBotItemsSeen(bot))
  const [deadlineTick, setDeadlineTick] = useState(0)
  const cachedItemsRef = useRef<{
    read: typeof read
    staleDays: number | null
    deadlineTick: number
    deadline: number | null
    items: BotItem[] | null
  } | null>(null)
  useEffect(() => {
    const cached = cachedItemsRef.current
    const now = Date.now()
    let items: BotItem[] | null
    let deadline: number | null
    if (
      cached &&
      cached.read === read &&
      cached.staleDays === staleDays &&
      cached.deadlineTick === deadlineTick &&
      (cached.deadline === null || cached.deadline > now)
    ) {
      items = cached.items
      deadline = cached.deadline
    } else {
      // Grouped as the list lands (staleness reads the clock), not during render.
      items = read
        ? read.items.filter((item) => botItemGroupOf(item, staleDays, now) === 'needs_you')
        : null
      const { staleInMs } = botItemsNeedingOwnerByBot(
        (read?.items ?? [])
          .filter((item) => item.status === 'needs_you')
          .map((item) => ({
            botId: key,
            lastActivityAt: item.lastActivityAt,
            snoozedUntil: item.snoozedUntil
          })),
        [{ id: key, itemsStale: bot.itemsStale }],
        now
      )
      deadline = staleInMs === undefined ? null : now + staleInMs
      cachedItemsRef.current = { read, staleDays, deadlineTick, deadline, items }
    }
    onItems(key, { items, seen })
    if (deadline === null) {
      return
    }
    const timer = setTimeout(
      () => setDeadlineTick((tick) => tick + 1),
      Math.min(Math.max(1, deadline - now), MAX_TIMER_MS)
    )
    return () => clearTimeout(timer)
  }, [key, read, staleDays, bot.itemsStale, deadlineTick, seen, onItems])
  useEffect(() => () => onItems(key, undefined), [key, onItems])
  return read === null && state === 'failed' ? <BotItemsReadFailed onRetry={retry} /> : null
})

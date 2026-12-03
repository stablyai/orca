// The bot side of the inbox: which bots have items new to you, those items, and pending access requests.
import { recomputeOn } from '@/lib/recompute-on'
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  readBotNeedsYouOthersLast,
  readBots,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import type { HostAccessRequest } from '@/lib/bot-access-requests'
import { botRefKey } from '@/lib/bot-hosts'
import { readBotItemsSeen } from '@/lib/bot-items-seen'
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
import {
  botItemsKnownUpTo,
  botsWithItemMarkedUnread,
  type BotItemActivityMarks
} from './activity-inbox-bot-item-marks'
import { useLiveAccessRequests } from './use-live-access-requests'

// Inbox rows show Needs you items only, never worker badges, so worker notices do not need item re-reads.
const INBOX_ITEMS_KINDS: readonly BotChangeKind[] = ['items']
const MAX_TIMER_MS = 2 ** 31 - 1

// A primitive key, so the external-store snapshot is stable between notifications.
function readBotsNeedingYouKey(): string {
  return readActivityInboxBots(selectBotsEnabled(useAppStore.getState()))
    .map(({ bot, count }) => `${botRefKey(bot)}\u0000${count}`)
    .join('\u0001')
}

// An items notice can make a bot new without changing its count or the bot list, so the reader set keys on this too.
function readNewBotsKey(): string {
  if (!selectBotsEnabled(useAppStore.getState())) {
    return ''
  }
  let key = ''
  for (const bot of readBots()) {
    if (botHasNewNeedingYou(bot)) {
      key += `${botRefKey(bot)}\u0001`
    }
  }
  return key
}

/** The counted bots holding something new to you, as one primitive. */
export function useActivityInboxNewBotsKey(): string {
  return useSyncExternalStore(subscribeToBotsAndSeen, readNewBotsKey)
}

export type ActivityInboxBotSources = {
  /** Bots with items in Needs you; their items are read, since read items stay listed until cleared. */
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
  const bots = useMemo(
    () => recomputeOn([botsKey, allBots], () => readActivityInboxBots(botsEnabled)),
    [botsEnabled, botsKey, allBots]
  )
  const requests = useLiveAccessRequests()
  return { bots, requests: botsEnabled ? requests : NO_REQUESTS }
}

/**
 * Which counted bots to read. Under Unreads (`marks` given) only a bot with something new or an item marked unread
 * can list a row; a bot once read stays read for the visit, so a row you just read never vanishes or re-reads.
 */
export function createActivityInboxReaderSelector() {
  const reading = new Set<string>()
  return (
    bots: readonly ActivityInboxBot[],
    countedBotsByKey: ReadonlyMap<string, Bot>,
    marks: BotItemActivityMarks | null
  ): ActivityInboxBot[] => {
    const markedUnread = marks
      ? new Set(botsWithItemMarkedUnread(marks, new Set(countedBotsByKey.keys())))
      : null
    return bots.filter(({ bot }) => {
      const key = botRefKey(bot)
      if (!markedUnread || reading.has(key) || markedUnread.has(key) || botHasNewNeedingYou(bot)) {
        reading.add(key)
        return true
      }
      return false
    })
  }
}

/**
 * A bot's items in Needs you, as its Items tab groups them, and the seen mark they're told against: the bot's as
 * this visit opened, or null when its host is too old to keep one (every item is a to-do). `items` is null until
 * its list has been read.
 */
export type BotItemsNeedingYou = {
  items: BotItem[] | null
  /** Every item still in Needs you, snoozed and stale too, so their marks outlive the snooze; null with `items`. */
  open: BotItem[] | null
  seen: number | null
  /** A read landed this visit; until then `items` may be a kept list that misses items added since. */
  landed: boolean
  /** Landed, its latest read didn't fail, and no re-read due, running or deferred while hidden: only such a list
   *  may drop marks. */
  current: boolean
  /** The newest event the list is known to hold (its cursor and its items' last events); 0 with no list. A mark on
   *  an item it lacks that names a later event is newer than the list, so the list can't drop it. */
  knownUpTo: number
}

/**
 * Reads one bot's items while Activity is open, through the same shared read as its Items tab (one read per
 * bot, re-read on item notices only), and reports those in Needs you. A failed read offers Retry.
 */
export const ActivityInboxBotItemsReader = React.memo(function ActivityInboxBotItemsReader({
  bot,
  onItems,
  offerRetry = true,
  rereadHeld = true
}: {
  bot: Bot
  onItems: (key: string, value: BotItemsNeedingYou | undefined) => void
  /** Off where nothing is shown, like the rail's pruner: a failed read just waits for the next notice. */
  offerRetry?: boolean
  /** Off for the rail's pruner: a list the open inbox holds is current, so only notices re-read it. */
  rereadHeld?: boolean
}): React.JSX.Element | null {
  const { read, state, refreshFailed, landed, pending, retry } = useBotItems(
    bot,
    INBOX_ITEMS_KINDS,
    rereadHeld
  )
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
    open: BotItem[] | null
    knownUpTo: number
  } | null>(null)
  useEffect(() => {
    const cached = cachedItemsRef.current
    const now = Date.now()
    let items: BotItem[] | null
    let open: BotItem[] | null
    let deadline: number | null
    let knownUpTo: number
    if (
      cached &&
      cached.read === read &&
      cached.staleDays === staleDays &&
      cached.deadlineTick === deadlineTick &&
      (cached.deadline === null || cached.deadline > now)
    ) {
      items = cached.items
      open = cached.open
      deadline = cached.deadline
      knownUpTo = cached.knownUpTo
    } else {
      // Grouped as the list lands (staleness reads the clock), not during render.
      items = read
        ? read.items.filter((item) => botItemGroupOf(item, staleDays, now) === 'needs_you')
        : null
      open = read ? read.items.filter((item) => item.status === 'needs_you') : null
      const { staleInMs } = botItemsNeedingOwnerByBot(
        (open ?? []).map((item) => ({
          botId: key,
          lastActivityAt: item.lastActivityAt,
          snoozedUntil: item.snoozedUntil
        })),
        [{ id: key, itemsStale: bot.itemsStale }],
        now
      )
      deadline = staleInMs === undefined ? null : now + staleInMs
      knownUpTo = read ? botItemsKnownUpTo(read) : 0
      cachedItemsRef.current = { read, staleDays, deadlineTick, deadline, items, open, knownUpTo }
    }
    // A failed re-read keeps the last good list, which may miss items another device marked since.
    const current = landed && !pending && !refreshFailed
    onItems(key, { items, open, seen, landed, current, knownUpTo })
    if (deadline === null) {
      return
    }
    const timer = setTimeout(
      () => setDeadlineTick((tick) => tick + 1),
      Math.min(Math.max(1, deadline - now), MAX_TIMER_MS)
    )
    return () => clearTimeout(timer)
  }, [
    key,
    read,
    staleDays,
    bot.itemsStale,
    deadlineTick,
    seen,
    landed,
    pending,
    refreshFailed,
    onItems
  ])
  useEffect(() => () => onItems(key, undefined), [key, onItems])
  return offerRetry && read === null && state === 'failed' ? (
    <BotItemsReadFailed onRetry={retry} />
  ) : null
})

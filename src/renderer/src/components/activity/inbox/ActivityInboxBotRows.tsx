// The bot side of the inbox: which bots have items in Needs you, those items, and pending access requests.
import { recomputeOn } from '@/lib/recompute-on'
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import {
  readBotHostState,
  readBotNeedsYouOthersLast,
  readBots,
  subscribeToBotChanges
} from '@/lib/bot-catalog-snapshot'
import type { HostAccessRequest } from '@/lib/bot-access-requests'
import { botRefKey } from '@/lib/bot-hosts'
import { readBotItemsSeen } from '@/lib/bot-items-seen'
import { useBotNeedsYouItems, type BotNeedsYouItemsRead } from './use-bot-needs-you-items'
import { BotItemsReadFailed } from '@/components/bots/items/BotItemsReadFailed'
import { useAppStore } from '@/store'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { useBotItemsSeenMark } from '@/components/bots/items/use-bot-items-seen-mark'
import type { Bot } from '../../../../../shared/bot-types'
import { parseBotItemEventId, type BotItem } from '../../../../../shared/bots/bot-items'
import {
  readActivityInboxBots,
  subscribeToBotsAndSeen,
  type ActivityInboxBot
} from './activity-inbox'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { botItemsInNeedsYou } from './activity-inbox-bot-item-reads'
import { useLiveAccessRequests } from './use-live-access-requests'

const MAX_TIMER_MS = 2 ** 31 - 1

// A primitive key, so the external-store snapshot is stable between notifications.
function readBotsNeedingYouKey(): string {
  return readActivityInboxBots(selectBotsEnabled(useAppStore.getState()))
    .map(({ bot, count }) => `${botRefKey(bot)}\u0000${count}`)
    .join('\u0001')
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
  // The bot list's identity too, so a renamed bot reaches the rows.
  const allBots = useSyncExternalStore(subscribeToBotChanges, readBots)
  const bots = useMemo(
    () => recomputeOn([botsKey, allBots], () => readActivityInboxBots(botsEnabled)),
    [botsEnabled, botsKey, allBots]
  )
  const requests = useLiveAccessRequests()
  return { bots, requests: botsEnabled ? requests : NO_REQUESTS }
}

/** The opened item's bot as listed now; null when it is counted, deleted, or its host isn't live: nothing to read. */
export function useKeptItemBot(
  opened: ActivityInboxEntry | null,
  countedBotsByKey: ReadonlyMap<string, Bot>
): Bot | null {
  const botsEnabled = useAppStore(selectBotsEnabled)
  const bot = botsEnabled && opened?.kind === 'item' ? opened.bot : null
  return useSyncExternalStore(subscribeToBotChanges, () =>
    bot && !countedBotsByKey.has(botRefKey(bot)) && readBotHostState(bot.hostId) === 'live'
      ? (readBots().find(({ id, hostId }) => id === bot.id && hostId === bot.hostId) ?? null)
      : null
  )
}

/**
 * A bot's items in Needs you, as its Items tab groups them, and the seen mark they're told against: the bot's as
 * this visit opened, or null when its host is too old to keep one (every item is a to-do). `items` is null until
 * its list has been read.
 */
export type BotItemsNeedingYou = {
  items: BotItem[] | null
  /** Every item still in Needs you, including snoozed items, for mark pruning; null with `items`. */
  open: BotItem[] | null
  seen: number | null
  /** A read landed this visit; until then `items` may be a kept list that misses items added since. */
  landed: boolean
  /** Landed, its latest read didn't fail, and no re-read due, running or deferred while hidden: only such a list
   *  may drop marks. */
  current: boolean
  /** The list read `items` and `open` come from: `current` is checked against the store again before it decides. */
  source: BotNeedsYouItemsRead | null
}

/**
 * Reads one bot's Needs you items while Activity is open, shared between ActivityInbox and the rail's mark
 * pruner (one read per bot, re-read on item notices only). A failed read offers Retry.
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
  const { read, state, refreshFailed, landed, pending, retry } = useBotNeedsYouItems(
    bot,
    rereadHeld
  )
  const key = botRefKey(bot)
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
    deadlineTick: number
    deadline: number | null
    items: BotItem[] | null
    open: BotItem[] | null
  } | null>(null)
  useEffect(() => {
    const cached = cachedItemsRef.current
    const now = Date.now()
    let items: BotItem[] | null
    let open: BotItem[] | null
    let deadline: number | null
    if (
      cached &&
      cached.read === read &&
      cached.deadlineTick === deadlineTick &&
      (cached.deadline === null || cached.deadline > now)
    ) {
      items = cached.items
      open = cached.open
      deadline = cached.deadline
    } else {
      const listed = read ? botItemsInNeedsYou(read.items, now) : null
      items = listed?.items ?? null
      open = listed?.open ?? null
      deadline = listed?.deadline ?? null
      cachedItemsRef.current = { read, deadlineTick, deadline, items, open }
    }
    // A failed re-read keeps the last good list, which may miss items another device marked since.
    const current = landed && !pending && !refreshFailed
    onItems(key, { items, open, seen, landed, current, source: read })
    if (deadline === null) {
      return
    }
    const timer = setTimeout(
      () => setDeadlineTick((tick) => tick + 1),
      Math.min(Math.max(1, deadline - now), MAX_TIMER_MS)
    )
    return () => clearTimeout(timer)
  }, [key, read, deadlineTick, seen, landed, pending, refreshFailed, onItems])
  useEffect(() => () => onItems(key, undefined), [key, onItems])
  return offerRetry && read === null && state === 'failed' ? (
    <BotItemsReadFailed onRetry={retry} />
  ) : null
})

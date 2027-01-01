// Bot items in the inbox: which are listed (every Needs you item you haven't cleared), which are read, and the
// writes behind reading or re-marking them. Per-item marks sync through the bot's host to paired devices; the bot's
// seen cursor on its host also advances once every listed item of that bot is read.
import { useAppStore } from '@/store'
import { BoundedMap } from '#shared/collections/bounded-map'
import { botRefKey } from '@/lib/bot-hosts'
import {
  markBotItemsSeen,
  readBotItemsCleared,
  readBotItemsSeen,
  resendBotItemsCleared
} from '@/lib/bot-items-seen'
import { queueBotItemMarkPrunes } from '@/lib/bot-item-mark-host-sync'
import {
  botNeedsYouItemsLastRead,
  isBotNeedsYouItemsReadCurrent
} from '@/components/bots/hosts/use-bot-needs-you-items'
import { botHostTakes } from '@/components/bots/hosts/bot-host-capability'
import { BOTS_ITEM_MARK_PRUNE_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItemsListRead } from '../../../../../shared/bots/items/bot-item-schema'
import {
  botItemEventId,
  isBotItemSnoozed,
  type BotItem
} from '../../../../../shared/bots/items/bot-items'
import {
  BOT_ITEM_ACTIVITY_MARKS_MAX,
  botItemMarkKeysByBot,
  type BotItemActivityMark
} from '../../../../../shared/bots/items/bot-item-activity-marks'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { BotItemsNeedingYou } from './ActivityInboxBotRows'
import {
  botItemMarkKey,
  botItemReadThrough,
  botItemOthersLast,
  isBotItemCleared,
  isBotItemUnread,
  pruneBotItemMarksPatch,
  readBotItemMark,
  readBotItemMarkPatch,
  unreadBotItemMarkPatch,
  type BotItemActivityMarks
} from './activity-inbox-bot-item-marks'
import { isBotDroppedByLiveHost } from './activity-inbox'

export type ItemEntry = Extract<ActivityInboxEntry, { kind: 'item' }>
export type BotItemsByBot = ReadonlyMap<string, BotItemsNeedingYou>

/** Each frame has one final report per bot. Copy the previous map only on the first change. */
export function withBotItemsNeedingYou(
  previous: BotItemsByBot,
  reports: ReadonlyMap<string, BotItemsNeedingYou | undefined>
): BotItemsByBot {
  let next: Map<string, BotItemsNeedingYou> | undefined
  for (const [key, value] of reports) {
    const current = previous.get(key)
    if (
      current === value ||
      (current !== undefined &&
        value !== undefined &&
        current.items === value.items &&
        current.open === value.open &&
        current.seen === value.seen &&
        current.landed === value.landed &&
        current.current === value.current &&
        current.source === value.source)
    ) {
      continue
    }
    next ??= new Map(previous)
    if (value) {
      next.set(key, value)
    } else {
      next.delete(key)
    }
  }
  return next ?? previous
}

/**
 * `items` is the visible Needs you group. `open` includes snoozed items for mark pruning.
 */
export function botItemsInNeedsYou(
  read: readonly BotItem[],
  now: number
): { items: BotItem[]; open: BotItem[]; deadline: number | null } {
  const items: BotItem[] = []
  const open: BotItem[] = []
  let nextWake = Infinity
  for (const item of read) {
    if (item.status !== 'needs_you') {
      continue
    }
    open.push(item)
    if (item.snoozedUntil !== null && item.snoozedUntil > now) {
      nextWake = Math.min(nextWake, item.snoozedUntil)
    } else {
      items.push(item)
    }
  }
  return { items, open, deadline: nextWake < Infinity ? nextWake : null }
}

/**
 * Whether a fresh read of the bot's items, from a host live now, shows the item out of Needs you: not listed,
 * another status, or snoozed. A kept, behind or failed read, or an offline host's last one (it may have changed
 * since), shows nothing, so a kept row keeps its question.
 */
export function botItemLeftNeedsYou(
  list: {
    read: { items: readonly BotItem[] } | null
    landed: boolean
    pending: boolean
    refreshFailed: boolean
  },
  uid: string,
  now: number,
  hostLive: boolean
): boolean {
  if (!hostLive || !list.read || !list.landed || list.pending || list.refreshFailed) {
    return false
  }
  const item = list.read.items.find((candidate) => candidate.uid === uid)
  return !item || item.status !== 'needs_you' || isBotItemSnoozed(item, now)
}

export const itemEntryKey = (bot: Bot, item: BotItem): string =>
  `item:${botRefKey(bot)}:${item.uid}`

// Leaving Needs you can prune the mark before the bot cursor catches up. Keep this window's reads for previews only.
const inboxReads = new BoundedMap<string, number>({ maxEntries: BOT_ITEM_ACTIVITY_MARKS_MAX })

function inboxReadThrough(
  bot: Bot,
  item: BotItem,
  seen: number | null,
  mark: BotItemActivityMark | undefined
): number | undefined {
  const local = inboxReads.peek(botItemMarkKey(bot, item)) ?? 0
  return botItemReadThrough(item, seen === null ? null : Math.max(seen, local), mark)
}

/** Every Needs you item of the counted bots except cleared ones; the opened one stays even once cleared. */
export function buildBotItemEntries(
  itemsByBot: BotItemsByBot,
  countedBotsByKey: ReadonlyMap<string, Bot>,
  marks: BotItemActivityMarks,
  openedKey: string | null
): ItemEntry[] {
  const entries: ItemEntry[] = []
  for (const [botKey, { items, seen }] of itemsByBot) {
    const bot = countedBotsByKey.get(botKey)
    if (!bot) {
      continue
    }
    // An older host keeps no mark the inbox can read: its items are to-dos, listed until answered.
    const todo = seen === null
    const botCleared = readBotItemsCleared(bot)
    for (const item of items ?? []) {
      const key = itemEntryKey(bot, item)
      const mark = readBotItemMark(marks, bot, item)
      const cleared = !todo && isBotItemCleared(mark, item, botCleared)
      if (cleared && openedKey !== key) {
        continue
      }
      entries.push({
        kind: 'item',
        key,
        at: item.lastActivityAt,
        bot,
        item,
        readThrough: inboxReadThrough(bot, item, seen, mark),
        read: !isBotItemUnread(item, seen, mark),
        ...(cleared ? { openedOnly: true as const } : {}),
        ...(todo ? { todo: true as const } : {})
      })
    }
  }
  return entries
}

// A kept row missed list updates since it opened. Refresh its snapshot only on the next open.
export function reopenKeptItem(entry: ItemEntry): ItemEntry {
  const { bot, item, readThrough } = entry
  if (readThrough === undefined) {
    return entry
  }
  const mark = readBotItemMark(useAppStore.getState().botItemActivityMarks, bot, item)
  const seen = Math.max(readThrough, readBotItemsSeen(bot))
  // The kept snapshot can predate events another device read or marked unread. Follow the item's current
  // latest non-owner event so a manual unread on it is not swallowed by the read cursor; a stale unread mark
  // on an older event must not pull the boundary back once a newer event exists.
  const live = botNeedsYouItemsLastRead(bot)?.find((candidate) => candidate.uid === item.uid)
  const othersLast = Math.max(
    botItemOthersLast(item),
    live ? botItemOthersLast(live) : 0,
    mark?.seen ?? 0,
    mark?.unread ?? 0
  )
  const current =
    othersLast === botItemOthersLast(item)
      ? item
      : { ...item, othersLastEventId: botItemEventId(othersLast) }
  return { ...entry, readThrough: inboxReadThrough(bot, current, seen, mark) }
}

/** The bot's report, when its list is current as of now: only such a list may move shared state. */
export function currentBotItems(
  itemsByBot: BotItemsByBot,
  bot: Bot
): (BotItemsNeedingYou & { items: BotItem[]; open: BotItem[] }) | null {
  const state = itemsByBot.get(botRefKey(bot))
  const { items, open, source } = state ?? {}
  return state?.current && items && open && source && isBotNeedsYouItemsReadCurrent(bot, source)
    ? { ...state, items, open }
    : null
}

/**
 * Moves the bot's host cursor up to its newest Needs you event once every item is read or cleared under
 * `marks`, so the bell and other devices see them done. A later unseen event keeps it where it is. Only from a
 * current list: a kept, behind or failed one may lack an unread item older than the ones it holds.
 */
export function advanceBotItemCursors(
  itemsByBot: BotItemsByBot,
  bots: Iterable<Bot>,
  marks: BotItemActivityMarks
): void {
  for (const bot of bots) {
    // A clear a failed or offline send left out goes again once the bot list shows its host without it.
    resendBotItemsCleared(bot)
    const state = currentBotItems(itemsByBot, bot)
    if (!state?.items.length || state.seen === null) {
      continue
    }
    const botCleared = readBotItemsCleared(bot)
    const done = state.items.every((item) => {
      const mark = readBotItemMark(marks, bot, item)
      return isBotItemCleared(mark, item, botCleared) || !isBotItemUnread(item, state.seen, mark)
    })
    if (!done) {
      continue
    }
    const upTo = Math.max(...state.items.map(botItemOthersLast))
    if (upTo > readBotItemsSeen(bot)) {
      void markBotItemsSeen(bot, botItemEventId(upTo))
    }
  }
}

function applyItemMarks(
  entries: readonly ItemEntry[],
  next: (mark: BotItemActivityMark | undefined, item: BotItem) => BotItemActivityMark | null
): BotItemActivityMarks {
  const state = useAppStore.getState()
  const patch: Record<string, BotItemActivityMark | null> = {}
  for (const entry of entries) {
    const key = botItemMarkKey(entry.bot, entry.item)
    patch[key] = next(state.botItemActivityMarks[key], entry.item)
  }
  state.applyBotItemActivityMarks(patch)
  return useAppStore.getState().botItemActivityMarks
}

export function markBotItemEntriesRead(
  entries: readonly ItemEntry[],
  itemsByBot: BotItemsByBot
): void {
  const news = entries.filter((entry) => !entry.todo && !entry.gone)
  if (news.length === 0) {
    return
  }
  const marks = applyItemMarks(news, readBotItemMarkPatch)
  for (const { bot, item } of news) {
    const key = botItemMarkKey(bot, item)
    const seen = marks[key]?.seen
    if (seen !== undefined) {
      inboxReads.set(key, Math.max(inboxReads.peek(key) ?? 0, seen))
    }
  }
  const bots = new Map(news.map((entry) => [botRefKey(entry.bot), entry.bot]))
  advanceBotItemCursors(itemsByBot, bots.values(), marks)
}

export function markBotItemEntriesUnread(entries: readonly ItemEntry[]): void {
  const news = entries.filter((entry) => !entry.todo && !entry.gone)
  if (news.length > 0) {
    applyItemMarks(news, unreadBotItemMarkPatch)
  }
}

/**
 * Prunes each counted bot's marks against its items still in Needs you (see `pruneBotItemMarksPatch`), and every mark
 * of a bot its live host no longer lists (the inbox reads no list for it). One pass over the marks. A bot whose host
 * keeps the marks gets them as prune asks, which the host checks against its own items; only a host that keeps
 * none has them applied here.
 */
export function pruneBotItemMarks(
  itemsByBot: BotItemsByBot,
  countedBotsByKey: ReadonlyMap<string, Bot>,
  marks: BotItemActivityMarks,
  botsEnabled: boolean
): void {
  const patch: Record<string, BotItemActivityMark | null> = {}
  const keysByBot = botItemMarkKeysByBot(marks)
  for (const [botKey, keys] of keysByBot) {
    const bot = countedBotsByKey.get(botKey)
    // Only a current list decides: a kept, behind or failed one may miss an item another device has marked since.
    const state = bot && currentBotItems(itemsByBot, bot)
    if (bot && state?.source) {
      // The older of the visit's cursor and the bot's: a row read only by its mark must not flip mid-visit. A
      // host's marks keep such reads: another device's visit may hold an older cursor than this one knows.
      const seen = state.seen === null ? null : Math.min(state.seen, readBotItemsSeen(bot))
      const view = { listed: state.items, seen: bot.itemActivityMarks === undefined ? seen : null }
      const found = pruneBotItemMarksPatch(marks, bot, state.open, keys, view)
      if (found && !pruneOnHost(bot, state.source, marks, found)) {
        Object.assign(patch, found)
      }
    } else if (botsEnabled && !bot) {
      const [hostId, botId] = botKey.split('\u0000')
      if (isBotDroppedByLiveHost(hostId, botId)) {
        for (const key of keys) {
          patch[key] = null
        }
      }
    }
  }
  if (Object.keys(patch).length > 0) {
    useAppStore.getState().applyBotItemActivityMarks(patch)
  }
}

/** A small number per list read, so the prune asks it made are told apart without holding the read. */
const readTokens = new WeakMap<BotItemsListRead, number>()
let lastReadToken = 0

/**
 * Hands a bot's cleanups to its host as prune asks, which it checks against its own items; false when its host
 * keeps no marks. A host that keeps them but can't check asks gets none: its marks stay until it can.
 */
function pruneOnHost(
  bot: Bot,
  source: BotItemsListRead,
  marks: BotItemActivityMarks,
  found: Readonly<Record<string, BotItemActivityMark | null>>
): boolean {
  if (bot.itemActivityMarks === undefined) {
    return false
  }
  if (!botHostTakes(bot, BOTS_ITEM_MARK_PRUNE_RUNTIME_CAPABILITY)) {
    return true
  }
  let token = readTokens.get(source)
  if (token === undefined) {
    token = ++lastReadToken
    readTokens.set(source, token)
  }
  const asked = Object.fromEntries(Object.keys(found).map((key) => [key, marks[key]]))
  return queueBotItemMarkPrunes(bot, asked, token)
}

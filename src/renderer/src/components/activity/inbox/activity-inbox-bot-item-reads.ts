// Bot items in the inbox: which are listed (every Needs you item you haven't cleared), which are read, and the
// writes behind reading or re-marking them. Per-item marks sync through the bot's host to paired devices; the bot's
// seen cursor on its host also advances once every listed item of that bot is read.
import { useAppStore } from '@/store'
import { botRefKey } from '@/lib/bot-hosts'
import { markBotItemsSeen, readBotItemsSeen } from '@/lib/bot-items-seen'
import { queueBotItemMarkPrunes, readBotItemMarkTouchedSeq } from '@/lib/bot-item-mark-host-sync'
import { applyBotItemMarkEdits } from '@/lib/bot-item-marks-for-bot'
import { readBotHostItemsWatermark } from '@/lib/bot-catalog-snapshot'
import { isBotItemsReadCurrent } from '@/components/bots/items/use-bot-items'
import { botHostTakes } from '@/components/bots/bot-host-capability'
import { BOTS_ITEM_MARK_PRUNE_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItemsListRead } from '../../../../../shared/bots/bot-item-schema'
import { botItemEventId, type BotItem } from '../../../../../shared/bots/bot-items'
import { botItemGroupOf } from '../../../../../shared/bots/bot-item-groups'
import {
  botItemMarkKeysByBot,
  type BotItemActivityMark
} from '../../../../../shared/bots/bot-item-activity-marks'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { BotItemsNeedingYou } from './ActivityInboxBotRows'
import {
  botItemMarkKey,
  botItemOthersLast,
  isBotItemCleared,
  isBotItemUnread,
  pruneBotItemMarksPatch,
  readBotItemMark,
  unreadBotItemMarkPatch,
  type BotItemActivityMarks
} from './activity-inbox-bot-item-marks'
import { readBotItemMarkPatch } from '../../../../../shared/bots/bot-item-read-state'
import { isBotDroppedByLiveHost } from './activity-inbox'
import { isBotItemReadByReadAll } from '@/lib/bot-item-read-all-overlay'
import { readAllBotItems } from './activity-inbox-read-all'

export type ItemEntry = Extract<ActivityInboxEntry, { kind: 'item' }>
export type BotItemsByBot = ReadonlyMap<string, BotItemsNeedingYou>

/** `previous` with one bot's reported items; the same map when nothing a reader uses changed. */
export function withBotItemsNeedingYou(
  previous: BotItemsByBot,
  key: string,
  value: BotItemsNeedingYou | undefined
): BotItemsByBot {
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
      current.openSetMarkSeq === value.openSetMarkSeq &&
      current.source === value.source)
  ) {
    return previous
  }
  const next = new Map(previous)
  if (value) {
    next.set(key, value)
  } else {
    next.delete(key)
  }
  return next
}

/**
 * A bot's read list as the inbox takes it: `items`, its Needs you group (what its Home counts: not snoozed, not
 * stale), which the inbox lists; `open`, every item still in Needs you, whose marks are kept.
 */
export function botItemsInNeedsYou(
  read: readonly BotItem[],
  staleDays: number | null,
  now: number
): { items: BotItem[]; open: BotItem[] } {
  return {
    items: read.filter((item) => botItemGroupOf(item, staleDays, now) === 'needs_you'),
    open: read.filter((item) => item.status === 'needs_you')
  }
}

export const itemEntryKey = (bot: Bot, item: BotItem): string =>
  `item:${botRefKey(bot)}:${item.uid}`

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
    for (const item of items ?? []) {
      const key = itemEntryKey(bot, item)
      const mark = readBotItemMark(marks, bot, item)
      if (!todo && isBotItemCleared(mark, item) && openedKey !== key) {
        continue
      }
      entries.push({
        kind: 'item',
        key,
        at: item.lastActivityAt,
        bot,
        item,
        // A Mark all read on its way reads what it covers until the host answers.
        read:
          !isBotItemUnread(item, seen, mark) ||
          (!todo && isBotItemReadByReadAll(botKey, item.uid, botItemOthersLast(item))),
        ...(todo ? { todo: true as const } : {})
      })
    }
  }
  return entries
}

/** The bot's report, when its list is current as of now: only such a list may move shared state. */
function currentBotItems(
  itemsByBot: BotItemsByBot,
  bot: Bot
): (BotItemsNeedingYou & { items: BotItem[]; open: BotItem[] }) | null {
  const state = itemsByBot.get(botRefKey(bot))
  const { items, open, source } = state ?? {}
  return state?.current && items && open && source && isBotItemsReadCurrent(bot, source)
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
    // A host that keeps the cursor below the oldest unread item moves it with each mark itself.
    if (readBotHostItemsWatermark(bot.hostId)) {
      continue
    }
    const state = currentBotItems(itemsByBot, bot)
    if (!state?.items.length || state.seen === null) {
      continue
    }
    const done = state.items.every((item) => {
      const mark = readBotItemMark(marks, bot, item)
      return isBotItemCleared(mark, item) || !isBotItemUnread(item, state.seen, mark)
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
  const marks = useAppStore.getState().botItemActivityMarks
  const patch: Record<string, BotItemActivityMark | null> = {}
  for (const entry of entries) {
    const key = botItemMarkKey(entry.bot, entry.item)
    patch[key] = next(readBotItemMark(marks, entry.bot, entry.item), entry.item)
  }
  applyBotItemMarkEdits(patch)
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
  const bots = new Map(news.map((entry) => [botRefKey(entry.bot), entry.bot]))
  advanceBotItemCursors(itemsByBot, bots.values(), marks)
}

/**
 * Mark all read over the rows on screen: per bot, one `readAll` up to its newest unread row when its host takes
 * one, else the rows' own marks. `recompute(bot)`: the newest event among that bot's rows unread now; `retry`:
 * Mark all read again over the inbox as it is then, a failure toast's "Try again".
 */
export function readAllBotItemEntries(
  rows: readonly ItemEntry[],
  itemsByBot: BotItemsByBot,
  recompute: (bot: Bot) => number | null,
  retry: () => void
): void {
  const byBot = new Map<string, ItemEntry[]>()
  for (const row of rows) {
    if (row.todo || row.gone) {
      continue
    }
    const key = botRefKey(row.bot)
    const list = byBot.get(key)
    if (list) {
      list.push(row)
    } else {
      byBot.set(key, [row])
    }
  }
  const legacy: ItemEntry[] = []
  for (const botRows of byBot.values()) {
    const bot = botRows[0].bot
    const through = Math.max(...botRows.map((row) => botItemOthersLast(row.item)))
    const fallback = (): void => markBotItemEntriesRead(botRows, itemsByBot)
    if (!readAllBotItems(bot, through, { recompute: () => recompute(bot), fallback, retry })) {
      legacy.push(...botRows)
    }
  }
  markBotItemEntriesRead(legacy, itemsByBot)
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
      const found = withProvenAbsence(
        pruneBotItemMarksPatch(marks, bot, state.open, keys, view),
        bot,
        state
      )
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

/**
 * The cleanups with each delete of a mark whose item the list lacks kept only when the list proves it gone: it
 * read the whole open set in one host call (`openSetMarkSeq`), sent after the key last changed here. A mark
 * adopted or written after the list was sent may be an item the list never saw.
 */
export function withProvenAbsence(
  found: Record<string, BotItemActivityMark | null> | null,
  bot: Bot,
  state: Pick<BotItemsNeedingYou, 'open' | 'openSetMarkSeq'>
): Record<string, BotItemActivityMark | null> | null {
  if (!found) {
    return null
  }
  const open = new Set((state.open ?? []).map((item) => botItemMarkKey(bot, item)))
  const proven = state.openSetMarkSeq
  let kept: Record<string, BotItemActivityMark | null> | null = null
  for (const [key, mark] of Object.entries(found)) {
    if (
      mark === null &&
      !open.has(key) &&
      (proven === null || readBotItemMarkTouchedSeq(key) > proven)
    ) {
      continue
    }
    kept ??= {}
    kept[key] = mark
  }
  return kept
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
  // A host that says itemsWatermark drops what no longer decides anything on each edit: never asked, nothing
  // dropped here.
  if (
    readBotHostItemsWatermark(bot.hostId) ||
    !botHostTakes(bot, BOTS_ITEM_MARK_PRUNE_RUNTIME_CAPABILITY)
  ) {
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

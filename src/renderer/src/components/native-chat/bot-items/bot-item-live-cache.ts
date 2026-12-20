// Session cache of chat items as their host has them: one read per (host, bot, item) shared by
// every mounted row and chip, plus notice tracking for folded legacy asks that still depend on status.
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { isBotItemViewOpen } from '@/components/bots/items/use-bot-item-view'
import { showBotItem } from '@/components/bots/items/use-bot-items'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { reconcileBotItemPendingComments } from '../../../../../shared/bots/bot-item-pending-comments'
import { hasBotItemAskEnded } from '../../../../../shared/bots/bot-item-question-answers'
import { botItemsNoticeParts } from '../../../../../shared/bots/bot-items-notice-parts'

type LiveItem = {
  item: BotItem | null
  listeners: Set<() => void>
  // Only one read runs at a time, so the newest always lands last; a notice during it reads once more.
  running: boolean
  again: boolean
  // True while a notice listener has kept this entry current since its last read started.
  current: boolean
  // `item` is from a read that landed current, with no change named since: its ask may take an answer.
  fresh: boolean
  // Answers the host took, by ask, until a read shows the ask ended.
  taken: Map<string, string>
}

// One notice listener per bot, for the items of it some row shows or a folded legacy ask watches.
type LiveBot = {
  shown: Map<string, LiveItem>
  legacy: Map<string, number>
  stopNotices: () => void
}

// Past this many, items no row shows are dropped, those shown longest ago first; until then one that
// mounts again paints at once.
const IDLE_LIMIT = 200
const liveItems = new Map<string, LiveItem>()
const liveBots = new Map<string, LiveBot>()
const cacheListeners = new Set<() => void>()
const resolvedAskKeys = new Set<string>()
const readLegacyKeys = new Set<string>()

export function liveItemKey(bot: BotRef, uid: string): string {
  return `${botRefKey(bot)}\u0000${uid}`
}

export function getLiveItem(key: string): BotItem | null {
  return liveItems.get(key)?.item ?? null
}

/** False from the moment a kept item may be out of date until a read of it lands. */
export function isLiveItemFresh(key: string): boolean {
  return liveItems.get(key)?.fresh === true
}

export function hasResolvedAsk(askKey: string): boolean {
  return resolvedAskKeys.has(askKey)
}

export function setAskResolved(askKey: string, done: boolean): void {
  if (done) {
    resolvedAskKeys.add(askKey)
  } else {
    resolvedAskKeys.delete(askKey)
  }
}

/** An answer the host took: reads that still show its ask waiting are older. */
export function rememberTakenAnswer(bot: BotRef, uid: string, askId: string, text: string): void {
  const entry = liveItems.get(liveItemKey(bot, uid))
  if (!entry || (entry.item && hasBotItemAskEnded(entry.item, askId))) {
    return
  }
  entry.taken.set(askId, text)
  notifyRows(entry)
}

export function getTakenAnswer(key: string, askId: string): string | null {
  return liveItems.get(key)?.taken.get(askId) ?? null
}

export function subscribeLiveReadCache(listener: () => void): () => void {
  cacheListeners.add(listener)
  return () => {
    cacheListeners.delete(listener)
  }
}

function ensureLiveItem(key: string): LiveItem {
  const entry = liveItems.get(key) ?? {
    item: null,
    listeners: new Set<() => void>(),
    running: false,
    again: false,
    current: false,
    fresh: false,
    taken: new Map<string, string>()
  }
  // Most recently shown last, so the idle ones dropped first are those shown longest ago.
  liveItems.delete(key)
  liveItems.set(key, entry)
  return entry
}

function notifyRows(entry: LiveItem): void {
  for (const listener of entry.listeners) {
    listener()
  }
}

function markEntryStale(entry: LiveItem): void {
  entry.current = false
  if (entry.fresh) {
    entry.fresh = false
    notifyRows(entry)
  }
}

function markStale(bot: BotRef, uid: string): void {
  const entry = liveItems.get(liveItemKey(bot, uid))
  if (entry) {
    markEntryStale(entry)
  }
}

function hasTrackedLegacyRead(bot: BotRef, uid: string): boolean {
  const key = liveItemKey(bot, uid)
  return (
    readLegacyKeys.has(key) ||
    liveItems.get(key)?.item != null ||
    resolvedAskKeys.has(`${key}\u0000`)
  )
}

function isWatchedLegacyItem(bot: BotRef, uid: string): boolean {
  return liveBots.get(botRefKey(bot))?.legacy.has(uid) === true
}

function dropOldIdle(): void {
  let excess = liveItems.size - IDLE_LIMIT
  for (const [key, entry] of liveItems) {
    if (excess <= 0) {
      return
    }
    if (entry.listeners.size === 0 && !entry.running) {
      liveItems.delete(key)
      excess -= 1
    }
  }
}

function sameForRows(shown: BotItem | null, read: BotItem): boolean {
  return (
    shown !== null &&
    shown.lastEventId === read.lastEventId &&
    shown.status === read.status &&
    shown.waitingAsk === read.waitingAsk
  )
}

async function readLiveItem(entry: LiveItem, bot: BotRef, uid: string): Promise<void> {
  if (entry.running) {
    entry.again = true
    return
  }
  entry.running = true
  entry.current = true
  try {
    // After a first read, only the events since its newest: the row needs the item, not its Activity.
    const after = entry.item?.lastEventId
    const page = await showBotItem(bot, uid, after ? { after } : { newest: true })
    if (isWatchedLegacyItem(bot, uid)) {
      readLegacyKeys.add(liveItemKey(bot, uid))
    }
    // An open view of the item does this with its own read, so a sent comment never blinks out of it.
    if (!isBotItemViewOpen(bot, uid)) {
      reconcileBotItemPendingComments(liveItemKey(bot, uid), page.events)
    }
    for (const askId of entry.taken.keys()) {
      if (hasBotItemAskEnded(page.item, askId)) {
        entry.taken.delete(askId)
      }
    }
    const changed = !sameForRows(entry.item, page.item)
    // Not when a newer read is due, or the row left during this one: it may be out of date already.
    const refreshed = !entry.again && entry.fresh !== entry.current
    if (refreshed) {
      entry.fresh = entry.current
    }
    if (changed) {
      entry.item = page.item
    }
    if (changed || refreshed) {
      notifyRows(entry)
    }
    if (changed) {
      for (const listener of cacheListeners) {
        listener()
      }
    }
  } catch (error) {
    markEntryStale(entry)
    // A failed read keeps the last good one.
    console.warn('[bots] items: reading a chat item failed', error)
  }
  entry.running = false
  const again = entry.again
  entry.again = false
  if (again && (entry.listeners.size > 0 || isWatchedLegacyItem(bot, uid))) {
    void readLiveItem(entry, bot, uid)
    return
  }
  dropOldIdle()
}

/** Reads a shown item again now, when the host refused an answer to what its rows show. */
export function rereadLiveItem(bot: BotRef, uid: string): void {
  const entry = liveItems.get(liveItemKey(bot, uid))
  if (entry && entry.listeners.size > 0) {
    markEntryStale(entry)
    void readLiveItem(entry, bot, uid)
  }
}

function listenForBotNotices(bot: BotRef, liveBot: LiveBot): () => void {
  return onBotsChanged(
    (_host, scope) => {
      const named = botItemsNoticeParts(scope, bot.id)
      if (!named) {
        for (const [uid, entry] of liveBot.shown) {
          void readLiveItem(entry, bot, uid)
        }
        // Defer unshown legacy reads until shown again so reconnects do not burst all session items.
        for (const uid of liveBot.legacy.keys()) {
          if (!liveBot.shown.has(uid)) {
            markStale(bot, uid)
          }
        }
        return
      }
      for (const uid of named) {
        const entry = liveBot.shown.get(uid)
        if (entry) {
          markEntryStale(entry)
          void readLiveItem(entry, bot, uid)
        } else if (liveBot.legacy.has(uid) && hasTrackedLegacyRead(bot, uid)) {
          const unshown = ensureLiveItem(liveItemKey(bot, uid))
          markEntryStale(unshown)
          void readLiveItem(unshown, bot, uid)
        }
      }
    },
    bot.hostId,
    { botId: bot.id, kinds: ['items'] }
  )
}

function ensureLiveBot(bot: BotRef): LiveBot {
  const botKey = botRefKey(bot)
  let liveBot = liveBots.get(botKey)
  if (!liveBot) {
    const created: LiveBot = { shown: new Map(), legacy: new Map(), stopNotices: () => {} }
    created.stopNotices = listenForBotNotices(bot, created)
    liveBot = created
    liveBots.set(botKey, liveBot)
  }
  return liveBot
}

function dropLiveBotIfUnused(bot: BotRef): void {
  const botKey = botRefKey(bot)
  const liveBot = liveBots.get(botKey)
  if (liveBot && liveBot.shown.size === 0 && liveBot.legacy.size === 0) {
    liveBot.stopNotices()
    liveBots.delete(botKey)
  }
}

function showLiveItem(bot: BotRef, uid: string, entry: LiveItem): void {
  ensureLiveBot(bot).shown.set(uid, entry)
}

function hideLiveItem(bot: BotRef, uid: string): void {
  const liveBot = liveBots.get(botRefKey(bot))
  if (!liveBot) {
    return
  }
  liveBot.shown.delete(uid)
  if (!liveBot.legacy.has(uid)) {
    markStale(bot, uid)
  }
  dropLiveBotIfUnused(bot)
}

export function watchLegacyItems(
  hostId: BotRef['hostId'],
  targets: readonly { botId: string; uid: string }[]
): () => void {
  for (const { botId, uid } of targets) {
    const liveBot = ensureLiveBot({ hostId, id: botId })
    liveBot.legacy.set(uid, (liveBot.legacy.get(uid) ?? 0) + 1)
  }
  return () => {
    for (const { botId, uid } of targets) {
      const bot: BotRef = { hostId, id: botId }
      const liveBot = liveBots.get(botRefKey(bot))
      if (!liveBot) {
        continue
      }
      const next = (liveBot.legacy.get(uid) ?? 0) - 1
      if (next > 0) {
        liveBot.legacy.set(uid, next)
      } else {
        liveBot.legacy.delete(uid)
        if (!liveBot.shown.has(uid)) {
          markStale(bot, uid)
        }
      }
      dropLiveBotIfUnused(bot)
    }
  }
}

export function subscribeLiveItem(bot: BotRef, uid: string, listener: () => void): () => void {
  const entry = ensureLiveItem(liveItemKey(bot, uid))
  entry.listeners.add(listener)
  if (entry.listeners.size === 1) {
    showLiveItem(bot, uid, entry)
    // Notices may have come while nothing watched it, so read again unless kept current.
    if (!entry.current) {
      void readLiveItem(entry, bot, uid)
    }
  }
  return () => {
    entry.listeners.delete(listener)
    if (entry.listeners.size === 0) {
      hideLiveItem(bot, uid)
      dropOldIdle()
    }
  }
}

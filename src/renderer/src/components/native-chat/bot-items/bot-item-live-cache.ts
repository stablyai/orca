// Session cache of chat items as their host has them: one read per (host, bot, item) shared by
// every mounted row and chip, plus notice tracking for folded legacy asks that still depend on status.
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { showBotItem } from '@/components/bots/items/list/use-bot-items'
import { botItemEventId, parseBotItemEventId, type BotItem } from '#shared/bots/items/bot-items'
import { botItemsNoticeParts } from '#shared/bots/items/bot-items-notice-parts'
import { createListenerSet } from '#shared/collections/listener-set'

export type LiveBotItem = BotItem & { waitingQuestionText?: string }

type LiveItem = {
  item: LiveBotItem | null
  listeners: Set<() => void>
  legacyReaders: number
  historyAsk?: string
  // Only one read runs at a time, so the newest always lands last; a notice during it reads once more.
  running: boolean
  again: boolean
  // True while a notice listener has kept this entry current since its last read started.
  current: boolean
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
const cacheListeners = createListenerSet()
const resolvedAskKeys = new Set<string>()
const readLegacyKeys = new Set<string>()

export function liveItemKey(bot: BotRef, uid: string): string {
  return `${botRefKey(bot)}\u0000${uid}`
}

export function getLiveItem(key: string): LiveBotItem | null {
  return liveItems.get(key)?.item ?? null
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

export const subscribeLiveReadCache = cacheListeners.subscribe

function ensureLiveItem(key: string): LiveItem {
  const entry = liveItems.get(key) ?? {
    item: null,
    listeners: new Set<() => void>(),
    legacyReaders: 0,
    running: false,
    again: false,
    current: false
  }
  // Most recently shown last, so the idle ones dropped first are those shown longest ago.
  liveItems.delete(key)
  liveItems.set(key, entry)
  return entry
}

function markStale(bot: BotRef, uid: string): void {
  const entry = liveItems.get(liveItemKey(bot, uid))
  if (entry) {
    entry.current = false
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
    shown.snoozedUntil === read.snoozedUntil &&
    shown.waitingAsk === read.waitingAsk
  )
}

async function readWaitingText(
  entry: LiveItem,
  bot: BotRef,
  uid: string,
  waiting: string
): Promise<void> {
  const id = parseBotItemEventId(waiting)
  if (id === null || entry.historyAsk === waiting) {
    return
  }
  entry.historyAsk = waiting
  try {
    const older = await showBotItem(bot, uid, {
      newest: true,
      before: botItemEventId(id + 1),
      eventsOnly: true
    })
    const text = older.events.find((event) => event.id === waiting)?.data.text
    const item = entry.item
    if (typeof text === 'string' && item?.waitingAsk === waiting && !item.waitingQuestionText) {
      entry.item = { ...item, waitingQuestionText: text }
      for (const listener of entry.listeners) {
        listener()
      }
    }
  } catch (error) {
    console.warn('[bots] items: reading an earlier waiting question failed', error)
  } finally {
    if (entry.historyAsk === waiting) {
      delete entry.historyAsk
    }
  }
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
    const waiting = page.item.waitingAsk
    const previous = entry.item
    let text: unknown
    if (waiting && page.item.question?.eventId !== waiting) {
      text =
        page.events.find((event) => event.id === waiting)?.data.text ??
        (previous?.question?.eventId === waiting
          ? previous.question.text
          : previous?.waitingAsk === waiting
            ? previous.waitingQuestionText
            : undefined)
    }
    const waitingText = typeof text === 'string' ? text : undefined
    if (!sameForRows(previous, page.item) || previous?.waitingQuestionText !== waitingText) {
      entry.item =
        waitingText !== undefined ? { ...page.item, waitingQuestionText: waitingText } : page.item
      for (const listener of entry.listeners) {
        listener()
      }
      cacheListeners.notify()
    }
    if (
      waiting &&
      page.item.question?.eventId !== waiting &&
      !waitingText &&
      entry.legacyReaders > 0
    ) {
      void readWaitingText(entry, bot, uid, waiting)
    }
  } catch (error) {
    entry.current = false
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
          void readLiveItem(entry, bot, uid)
        } else if (liveBot.legacy.has(uid) && hasTrackedLegacyRead(bot, uid)) {
          void readLiveItem(ensureLiveItem(liveItemKey(bot, uid)), bot, uid)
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

export function subscribeLiveItem(
  bot: BotRef,
  uid: string,
  listener: () => void,
  legacy = false
): () => void {
  const entry = ensureLiveItem(liveItemKey(bot, uid))
  entry.listeners.add(listener)
  if (entry.listeners.size === 1) {
    showLiveItem(bot, uid, entry)
  }
  const firstLegacy = legacy && entry.legacyReaders === 0
  if (legacy) {
    entry.legacyReaders++
  }
  const item = entry.item
  const missingText =
    firstLegacy &&
    item?.waitingAsk &&
    item.question?.eventId !== item.waitingAsk &&
    !item.waitingQuestionText
  if (!entry.current) {
    void readLiveItem(entry, bot, uid)
  } else if (missingText && item?.waitingAsk && !entry.running) {
    void readWaitingText(entry, bot, uid, item.waitingAsk)
  }
  return () => {
    if (legacy) {
      entry.legacyReaders--
    }
    entry.listeners.delete(listener)
    if (entry.listeners.size === 0) {
      hideLiveItem(bot, uid)
      dropOldIdle()
    }
  }
}

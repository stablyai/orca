// A chat item as its host has it, one read per (host, bot, item) shared by every row and chip that
// shows it: read when the first of them mounts, and again when a host's items notice can name it.
// The last read stays for the session, so a row that mounts again paints from it. No timer.
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import { botItemLastRead, showBotItem } from '@/components/bots/items/use-bot-items'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { botItemHostWaitingAsk } from '../../../../../shared/bots/bot-item-question-answers'
import { botItemsNoticeParts } from '../../../../../shared/bots/bot-items-notice-parts'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import {
  nativeChatBotNoteAskedItems,
  type NativeChatBotAskedItem
} from '../../../../../shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'

type LiveItem = {
  item: BotItem | null
  listeners: Set<() => void>
  // Only one read runs at a time, so the newest always lands last; a notice during it reads once more.
  running: boolean
  again: boolean
}

// One notice listener per bot, for the items of it some row shows.
type LiveBot = { shown: Map<string, LiveItem>; stopNotices: () => void }

// Past this many, items no row shows are dropped, those shown longest ago first; until then one that
// mounts again paints at once.
const IDLE_LIMIT = 200
const liveItems = new Map<string, LiveItem>()
const liveBots = new Map<string, LiveBot>()

function liveItemKey(bot: BotRef, uid: string): string {
  return `${botRefKey(bot)}\u0000${uid}`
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
  try {
    // After a first read, only the events since its newest: the row needs the item, not its Activity.
    const after = entry.item?.lastEventId
    const page = await showBotItem(bot, uid, after ? { after } : { newest: true })
    if (!sameForRows(entry.item, page.item)) {
      entry.item = page.item
      for (const listener of entry.listeners) {
        listener()
      }
    }
  } catch (error) {
    // A failed read keeps the last good one.
    console.warn('[bots] items: reading a chat item failed', error)
  }
  entry.running = false
  const again = entry.again
  entry.again = false
  if (again && entry.listeners.size > 0) {
    void readLiveItem(entry, bot, uid)
    return
  }
  dropOldIdle()
}

function listenForBotNotices(bot: BotRef, shown: Map<string, LiveItem>): () => void {
  return onBotsChanged(
    (_host, scope) => {
      const named = botItemsNoticeParts(scope, bot.id)
      if (!named) {
        for (const [uid, entry] of shown) {
          void readLiveItem(entry, bot, uid)
        }
        return
      }
      for (const uid of named) {
        const entry = shown.get(uid)
        if (entry) {
          void readLiveItem(entry, bot, uid)
        }
      }
    },
    bot.hostId,
    { botId: bot.id, kinds: ['items'] }
  )
}

function showLiveItem(bot: BotRef, uid: string, entry: LiveItem): void {
  const botKey = botRefKey(bot)
  let liveBot = liveBots.get(botKey)
  if (!liveBot) {
    const shown = new Map<string, LiveItem>()
    liveBot = { shown, stopNotices: listenForBotNotices(bot, shown) }
    liveBots.set(botKey, liveBot)
  }
  liveBot.shown.set(uid, entry)
}

function hideLiveItem(bot: BotRef, uid: string): void {
  const botKey = botRefKey(bot)
  const liveBot = liveBots.get(botKey)
  if (!liveBot) {
    return
  }
  liveBot.shown.delete(uid)
  if (liveBot.shown.size === 0) {
    liveBot.stopNotices()
    liveBots.delete(botKey)
  }
}

function subscribeLiveItem(bot: BotRef, uid: string, listener: () => void): () => void {
  const key = liveItemKey(bot, uid)
  const entry = liveItems.get(key) ?? {
    item: null,
    listeners: new Set<() => void>(),
    running: false,
    again: false
  }
  // Most recently shown last, so the idle ones dropped first are those shown longest ago.
  liveItems.delete(key)
  liveItems.set(key, entry)
  entry.listeners.add(listener)
  if (entry.listeners.size === 1) {
    showLiveItem(bot, uid, entry)
    // Notices may have come while no row showed it, so the first row to mount reads again.
    void readLiveItem(entry, bot, uid)
  }
  return () => {
    entry.listeners.delete(listener)
    if (entry.listeners.size === 0) {
      hideLiveItem(bot, uid)
      dropOldIdle()
    }
  }
}

const subscribeToNothing = (): (() => void) => () => {}

/** Null until the host's own read lands: a list read carries no waiting ask, so it cannot stand in. */
export function useBotItemLiveRead(bot: BotRef | null, uid: string): BotItem | null {
  const hostId = bot?.hostId ?? null
  const id = bot?.id ?? null
  const subscribe = useCallback(
    (listener: () => void) =>
      hostId && id ? subscribeLiveItem({ hostId, id }, uid, listener) : subscribeToNothing(),
    [hostId, id, uid]
  )
  const snapshot = useCallback(
    () => (hostId && id ? (liveItems.get(liveItemKey({ hostId, id }, uid))?.item ?? null) : null),
    [hostId, id, uid]
  )
  return useSyncExternalStore(subscribe, snapshot)
}

/** Whether an asked item still waits on the owner; unknown live reads stay open by default. */
export function isBotAskedItemWaiting(
  item: NativeChatBotAskedItem,
  live: BotItem | null | undefined
): boolean {
  return (
    !live ||
    (item.questionId
      ? botItemHostWaitingAsk(live) === item.questionId
      : live.status === 'needs_you')
  )
}

type WatchedAsk = {
  messageId: string
  checks: { key: string; item: NativeChatBotAskedItem }[]
}

const NO_WATCHED_ASKS: readonly WatchedAsk[] = []

function encodeLiveTargets(targets: readonly { bot: BotRef; uid: string }[]): string {
  return targets.map(({ bot, uid }) => `${bot.id}\u0001${uid}`).join('\u0002')
}

function decodeLiveTargets(
  hostId: BotRef['hostId'],
  encoded: string
): { bot: BotRef; uid: string }[] {
  if (!encoded) {
    return []
  }
  return encoded.split('\u0002').map((part) => {
    const [id = '', uid = ''] = part.split('\u0001')
    return { bot: { hostId, id }, uid }
  })
}

function sameStringSet(
  a: ReadonlySet<string> | undefined,
  b: ReadonlySet<string> | undefined
): boolean {
  if (a === b) {
    return true
  }
  if (!a || !b || a.size !== b.size) {
    return false
  }
  for (const id of a) {
    if (!b.has(id)) {
      return false
    }
  }
  return true
}

/** Message ids of asks whose items have moved on (answered, superseded, closed) so they can fold. */
export function useResolvedAskMessageIds(
  enabled: boolean,
  bot: BotRef | null,
  messages: readonly NativeChatMessage[]
): ReadonlySet<string> | undefined {
  const hostId = bot?.hostId ?? null
  const botId = bot?.id ?? null
  const { asks, targetsKey } = useMemo(() => {
    if (!enabled || !hostId || !botId) {
      return { asks: NO_WATCHED_ASKS, targetsKey: '' }
    }
    const askList: WatchedAsk[] = []
    const unique = new Map<string, { bot: BotRef; uid: string }>()
    for (const message of messages) {
      const note = message.botItemNote
      if (!note) {
        continue
      }
      const items = nativeChatBotNoteAskedItems(note)
      if (!items.length) {
        continue
      }
      const itemBot: BotRef = { hostId, id: note.owner?.botId ?? botId }
      const checks = items.map((item) => {
        const key = liveItemKey(itemBot, item.uid)
        if (!unique.has(key)) {
          unique.set(key, { bot: itemBot, uid: item.uid })
        }
        return { key, item }
      })
      askList.push({ messageId: message.id, checks })
    }
    if (!askList.length) {
      return { asks: NO_WATCHED_ASKS, targetsKey: '' }
    }
    return {
      asks: askList,
      targetsKey: encodeLiveTargets([...unique.values()])
    }
  }, [enabled, hostId, botId, messages])
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!hostId || !targetsKey) {
        return subscribeToNothing()
      }
      const stops = decodeLiveTargets(hostId, targetsKey).map((target) =>
        subscribeLiveItem(target.bot, target.uid, listener)
      )
      return () => {
        for (const stop of stops) {
          stop()
        }
      }
    },
    [hostId, targetsKey]
  )
  const previousRef = useRef<ReadonlySet<string> | undefined>(undefined)
  const snapshot = useCallback((): ReadonlySet<string> | undefined => {
    if (!asks.length) {
      previousRef.current = undefined
      return undefined
    }
    let next: Set<string> | undefined
    for (const ask of asks) {
      const resolved = ask.checks.every(({ key, item }) => {
        const live = liveItems.get(key)?.item
        return live != null && !isBotAskedItemWaiting(item, live)
      })
      if (resolved) {
        if (next === undefined) {
          next = new Set()
        }
        next.add(ask.messageId)
      }
    }
    if (sameStringSet(previousRef.current, next)) {
      return previousRef.current
    }
    previousRef.current = next
    return next
  }, [asks])
  return useSyncExternalStore(subscribe, snapshot)
}

/** A chip's preview: the open Items tab's last read shows until the live read lands. */
export function useBotItemChipPreview(bot: BotRef | null, uid: string): BotItem | null {
  const live = useBotItemLiveRead(bot, uid)
  return live ?? (bot ? botItemLastRead(bot, uid) : null)
}

// React hooks over the session's live chat-item cache: mounted rows read their item and follow
// notices; transcript folding passively tracks resolved asks without eagerly reading historical ones.
import { useCallback, useMemo, useRef, useSyncExternalStore } from 'react'
import type { BotRef } from '@/lib/bot-hosts'
import { botItemLastRead } from '@/components/bots/items/use-bot-items'
import type { BotItem } from '#shared/bots/items/bot-items'
import { hasBotItemAskEnded } from '#shared/bots/items/bot-item-question-answers'
import type { NativeChatMessage } from '#shared/native-chat/native-chat-types'
import {
  nativeChatBotNoteAskedItems,
  type NativeChatBotAskedItem
} from '#shared/native-chat/transcript/bot-chat/native-chat-bot-chat-rows'
import {
  getLiveItem,
  getTakenAnswer,
  hasLiveItemReadFailed,
  hasResolvedAsk,
  isLiveItemFresh,
  liveItemKey,
  setAskResolved,
  subscribeLiveItem,
  subscribeLiveReadCache,
  watchLegacyItems
} from './bot-item-live-cache'

const subscribeToNothing = (): (() => void) => () => {}

function useLiveItem<T>(bot: BotRef | null, uid: string, read: (key: string) => T): T | null {
  const hostId = bot?.hostId ?? null
  const id = bot?.id ?? null
  const subscribe = useCallback(
    (listener: () => void) =>
      hostId && id ? subscribeLiveItem({ hostId, id }, uid, listener) : subscribeToNothing(),
    [hostId, id, uid]
  )
  const snapshot = useCallback(
    () => (hostId && id ? read(liveItemKey({ hostId, id }, uid)) : null),
    [hostId, id, uid, read]
  )
  return useSyncExternalStore(subscribe, snapshot)
}

/** Null until the host's own read lands: a list read carries no waiting ask, so it cannot stand in. */
export function useBotItemLiveRead(bot: BotRef | null, uid: string): BotItem | null {
  return useLiveItem(bot, uid, getLiveItem)
}

/** Whether the live read is recent enough to answer its ask: a kept one shows before its reread. */
export function useIsBotItemLiveReadFresh(bot: BotRef, uid: string): boolean {
  return useLiveItem(bot, uid, isLiveItemFresh) === true
}

/** Whether the last try to read the item again failed. */
export function useHasBotItemLiveReadFailed(bot: BotRef, uid: string): boolean {
  return useLiveItem(bot, uid, hasLiveItemReadFailed) === true
}

/** The answer the host took for an ask, also while an older live read still shows it waiting. */
export function useBotAskTakenAnswer(
  bot: BotRef | null,
  uid: string,
  askId: string | undefined
): string | null {
  return useLiveItem(
    bot,
    uid,
    useCallback((key: string) => (askId ? getTakenAnswer(key, askId) : null), [askId])
  )
}

/** Whether an asked item still waits on the owner; unknown or older live reads stay open. */
export function isBotAskedItemWaiting(
  item: NativeChatBotAskedItem,
  live: BotItem | null | undefined
): boolean {
  if (!live) {
    return true
  }
  if (!item.questionId) {
    return live.status === 'needs_you'
  }
  return !hasBotItemAskEnded(live, item.questionId)
}

type WatchedAsk = {
  messageId: string
  checks: { key: string; botId: string; item: NativeChatBotAskedItem }[]
}

const NO_WATCHED_ASKS: readonly WatchedAsk[] = []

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

/** Passively watches cached live reads (driven by mounted rows) to report asks that moved on. */
export function useResolvedAskMessageIds(
  enabled: boolean,
  bot: BotRef | null,
  messages: readonly NativeChatMessage[]
): ReadonlySet<string> | undefined {
  const hostId = bot?.hostId ?? null
  const botId = bot?.id ?? null
  const asks = useMemo(() => {
    if (!enabled || !hostId || !botId) {
      return NO_WATCHED_ASKS
    }
    const askList: WatchedAsk[] = []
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
      const checks = items.map((item) => ({
        key: liveItemKey(itemBot, item.uid),
        botId: itemBot.id,
        item
      }))
      askList.push({ messageId: message.id, checks })
    }
    return askList.length ? askList : NO_WATCHED_ASKS
  }, [enabled, hostId, botId, messages])
  const legacyKey = useMemo(() => {
    if (!asks.length) {
      return ''
    }
    const seen = new Set<string>()
    for (const ask of asks) {
      for (const { botId: targetBotId, item } of ask.checks) {
        if (!item.questionId) {
          seen.add(`${targetBotId}\u0000${item.uid}`)
        }
      }
    }
    return seen.size ? [...seen].join('\u0001') : ''
  }, [asks])
  const hasAsks = asks.length > 0
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!hasAsks) {
        return () => {}
      }
      const stopCache = subscribeLiveReadCache(listener)
      const stopLegacy =
        hostId && legacyKey
          ? watchLegacyItems(
              hostId,
              legacyKey.split('\u0001').map((part) => {
                const split = part.indexOf('\u0000')
                return { botId: part.slice(0, split), uid: part.slice(split + 1) }
              })
            )
          : null
      return () => {
        stopCache()
        stopLegacy?.()
      }
    },
    [hasAsks, hostId, legacyKey]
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
        const askKey = `${key}\u0000${item.questionId ?? ''}`
        const live = getLiveItem(key)
        if (live != null) {
          const done = !isBotAskedItemWaiting(item, live)
          setAskResolved(askKey, done)
          return done
        }
        return hasResolvedAsk(askKey)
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

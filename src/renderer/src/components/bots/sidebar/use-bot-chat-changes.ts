import { useEffect, useMemo } from 'react'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { createBotReadRetry } from '@/lib/bot-read-retry'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { BotChatTreeRead } from '../../../../../shared/bots/chat-tree/bot-chat-tree'
import { OLDER_BOT_CHATS_MIN } from '../../../../../shared/bots/sidebar/bot-sidebar-older-chats'
import type { BotHostRead } from '../hosts/bot-host-read-store'
import { onBotDocumentVisibilityChange } from '@/lib/bot-visibility-listener'

export type BotChatChanges = {
  subscribe: (listener: () => void) => () => void
  getUnread: () => boolean
}

type ChangeNotices = {
  unread: boolean
  /** Bumped by each notice, so only the newest notice's read clears `unread`. */
  latest: number
  readers: number
  listeners: Set<() => void>
  retry: ReturnType<typeof createBotReadRetry>
  retryFailed: () => Promise<void> | undefined
  stop: () => void
}

/** Per bot, shared by every surface reading its chats (sidebar, Chats panel), for as long as any does:
 *  set by each change notice, cleared only when a read that started after the newest notice lands. */
const changeNoticesByBot = new Map<string, ChangeNotices>()

// One completion per actual chat-tree read, even when many notices share it.
export function watchChatTreeRead(
  key: string,
  automatic: boolean
): ((ok: boolean, error?: unknown) => void) | undefined {
  const notices = changeNoticesByBot.get(key)
  if (!notices) {
    return
  }
  // Activity polls supersede a pending retry without restarting the series.
  notices.retry.reset(!automatic)
  const notice = notices.latest
  return (ok, error) => {
    if (notice !== notices.latest || changeNoticesByBot.get(key) !== notices) {
      return
    }
    if (!ok) {
      notices.retry.schedule(error, notices.retryFailed)
      return
    }
    notices.retry.reset()
    if (!notices.unread) {
      return
    }
    // Let the read store finish settling its waiters before notifying React.
    queueMicrotask(() => {
      if (changeNoticesByBot.get(key) === notices && notice === notices.latest) {
        notices.unread = false
        notices.listeners.forEach((listener) => listener())
      }
    })
  }
}

function watchChangeNotices(
  bot: BotRef,
  key: string,
  chatTreeRead: BotHostRead<BotChatTreeRead>
): ChangeNotices {
  const retry = createBotReadRetry(bot.hostId, 'tree')
  const notices: ChangeNotices = {
    unread: false,
    latest: 0,
    readers: 0,
    listeners: new Set(),
    retry,
    retryFailed: () => chatTreeRead.retryFailed(key),
    stop: () => {}
  }
  // useBotHostRead requests the tree on attach and each notice, deferring hidden notices until visible.
  const onChanged = (): void => {
    retry.reset()
    notices.latest += 1
    if (!notices.unread) {
      notices.unread = true
      notices.listeners.forEach((listener) => listener())
    }
  }
  const onVisible = (): void => {
    if (
      notices.unread &&
      document.visibilityState === 'visible' &&
      !chatTreeRead.reading(key) &&
      (chatTreeRead.refreshFailed(key) || chatTreeRead.state(key) === 'failed')
    ) {
      retry.reset()
      chatTreeRead.request(bot)
    }
  }
  const stopListening = onBotsChanged(onChanged, bot.hostId, {
    botId: bot.id,
    kinds: chatTreeRead.kinds
  })
  const stopVisibility = onBotDocumentVisibilityChange(onVisible)
  notices.stop = () => {
    retry.reset()
    stopListening()
    stopVisibility()
  }
  return notices
}

function changesForBot(bot: BotRef, chatTreeRead: BotHostRead<BotChatTreeRead>) {
  const key = botRefKey(bot)
  function attach(listener: (() => void) | null): () => void {
    let notices = changeNoticesByBot.get(key)
    if (!notices) {
      notices = watchChangeNotices(bot, key, chatTreeRead)
      changeNoticesByBot.set(key, notices)
    }
    const watched = notices
    if (listener) {
      watched.listeners.add(listener)
    } else {
      watched.readers++
    }
    return () => {
      if (listener) {
        watched.listeners.delete(listener)
      } else {
        watched.readers--
      }
      if (
        watched.readers === 0 &&
        watched.listeners.size === 0 &&
        changeNoticesByBot.get(key) === watched
      ) {
        watched.stop()
        changeNoticesByBot.delete(key)
      }
    }
  }
  return {
    retain: () => attach(null),
    subscribe: attach,
    getUnread: () => changeNoticesByBot.get(key)?.unread ?? false
  }
}

export function useBotChatChanges(
  bot: BotRef | null,
  chatTreeRead: BotHostRead<BotChatTreeRead>
): BotChatChanges | null {
  const hostId = bot?.hostId
  const id = bot?.id
  const changes = useMemo(
    () => (hostId && id ? changesForBot({ hostId, id }, chatTreeRead) : null),
    [hostId, id, chatTreeRead]
  )
  // Every surface keeps the watch alive, even while no list can fold.
  useEffect(() => changes?.retain(), [changes])
  return changes
}

export function createPendingFoldReader(
  changes: BotChatChanges,
  foldTimes: ReadonlyMap<string, number>,
  now: number,
  readFolded: () => ReadonlySet<string> | undefined
): () => boolean {
  // Once every eligible chat is already folded, further notices need no list walk.
  let checked: ReadonlySet<string> | undefined
  return () => {
    if (!changes.getUnread()) {
      return false
    }
    const shown = readFolded()
    if (shown && shown === checked) {
      return false
    }
    let eligible = 0
    let hasNew = false
    for (const [id, at] of foldTimes) {
      if (at <= now) {
        eligible++
        hasNew = hasNew || !shown?.has(id)
        if (hasNew && eligible >= OLDER_BOT_CHATS_MIN) {
          return true
        }
      }
    }
    checked = shown
    return false
  }
}

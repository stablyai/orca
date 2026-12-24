import { useEffect, useMemo } from 'react'
import { botRefKey, type BotRef } from '@/lib/bot-hosts'
import { onBotsChanged } from '@/lib/bots-changed-window-event'
import type { BotChatTreeRead } from '../../../../shared/bots/bot-chat-tree'
import { OLDER_BOT_CHATS_MIN } from '../../../../shared/bots/bot-sidebar-older-chats'
import type { BotHostRead } from './bot-host-read-store'
import { onBotDocumentVisibilityChange } from './bot-visibility-listener'

export type BotChatChanges = {
  subscribe: (listener: () => void) => () => void
  getUnread: () => boolean
}

type ChangeNotices = {
  unread: boolean
  /** Bumped by each notice, so only the newest notice's read clears `unread`. */
  latest: number
  /** A notice came while the window was hidden; its read is asked for once it shows. */
  missed: boolean
  /** A settle is waiting on a read. */
  settling: boolean
  readers: number
  listeners: Set<() => void>
  /** Asks again for a read covering the newest notice: when a reader attaches while one is unread. */
  settle: () => void
  stop: () => void
}

/** Per bot, shared by every surface reading its chats (sidebar, Chats panel), for as long as any does:
 *  set by each change notice, cleared only when a read that started after the newest notice lands. */
const changeNoticesByBot = new Map<string, ChangeNotices>()

function watchChangeNotices(
  bot: BotRef,
  key: string,
  chatTreeRead: BotHostRead<BotChatTreeRead>
): ChangeNotices {
  const notices: ChangeNotices = {
    unread: false,
    latest: 0,
    missed: false,
    settling: false,
    readers: 0,
    listeners: new Set(),
    settle: () => {},
    stop: () => {}
  }
  const tell = (): void => notices.listeners.forEach((listener) => listener())
  // Unchanged answers notify no reader, so this waits on the read itself, not on the shown value. A read
  // that fails or never comes leaves `unread` set until a later covering read lands: the next notice's,
  // the window showing again, or a reader attaching (its own first read, shared, not an extra one).
  const settle = (): void => {
    const notice = notices.latest
    notices.settling = true
    void chatTreeRead.requestSettled(bot).then((settled) => {
      if (changeNoticesByBot.get(key) !== notices) {
        return
      }
      notices.settling = false
      if (settled.ok && notice === notices.latest) {
        notices.unread = false
        tell()
      }
    })
  }
  notices.settle = settle
  const onChanged = (): void => {
    notices.latest += 1
    if (!notices.unread) {
      notices.unread = true
      tell()
    }
    // A hidden window reads once it shows again, as the chat read itself does.
    if (document.visibilityState === 'visible') {
      settle()
    } else {
      notices.missed = true
    }
  }
  const onVisible = (): void => {
    if (
      (notices.missed || (notices.unread && !notices.settling)) &&
      document.visibilityState === 'visible'
    ) {
      notices.missed = false
      settle()
    }
  }
  const stopListening = onBotsChanged(onChanged, bot.hostId, {
    botId: bot.id,
    kinds: chatTreeRead.kinds
  })
  const stopVisibility = onBotDocumentVisibilityChange(onVisible)
  notices.stop = () => {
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
      // Only a new reader starts a read that an unsettled notice can share.
      if (watched.unread && !watched.settling && document.visibilityState === 'visible') {
        watched.settle()
      }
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

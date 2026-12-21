import { useSyncExternalStore } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionTurnCompletion } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import { withBotStorageLock } from './bot-storage-lock'
import {
  chatUnreadCount,
  mergeUnsavedReplies,
  readReplies,
  readRoomReplies,
  receiveReplies,
  type ChatUnread
} from './bot-message-unread'

// One key per host/chat keeps windows from overwriting other chats. No transcript text is stored.
const prefix = 'orca.bot-unread.v1:'
const keyOf = (host: string, session: string) => prefix + JSON.stringify([host, session])
const chats = new Map<string, ChatUnread>()
const frontiers = new Map<string, AgentJournalCursor>()
// Keep the last shared snapshot until the local changes have actually been written.
const unsavedBase = new Map<string, ChatUnread | undefined>()
const totals = new Map<string, number>()
const roomTotals = new Map<string, number>()
const roomKey = (row: string, room: string) => JSON.stringify([row, room])
const listeners = new Set<() => void>()
let loaded = false

function adjustTotals(chat: ChatUnread, delta: number): void {
  totals.set(chat.row, (totals.get(chat.row) ?? 0) + delta)
  if (chat.room) {
    const key = roomKey(chat.row, chat.room)
    roomTotals.set(key, (roomTotals.get(key) ?? 0) + delta)
  }
}

function update(key: string, next: ChatUnread | undefined): void {
  const prior = chats.get(key)
  if (prior === next) {
    return
  }
  if (prior) {
    adjustTotals(prior, -chatUnreadCount(prior))
  }
  if (next) {
    chats.set(key, next)
    adjustTotals(next, chatUnreadCount(next))
  } else {
    chats.delete(key)
  }
  for (const notify of listeners) {
    notify()
  }
}

function decode(raw: string | null): ChatUnread | undefined {
  try {
    const value: ChatUnread | null = raw ? JSON.parse(raw) : null
    if (
      value &&
      (typeof value.row !== 'string' ||
        typeof value.epoch !== 'string' ||
        (value.retired !== undefined && !Array.isArray(value.retired)) ||
        !Number.isSafeInteger(value.through) ||
        !Number.isSafeInteger(value.last) ||
        !Array.isArray(value.pending) ||
        !value.pending.every(
          (item) =>
            Number.isSafeInteger(item.sequence) &&
            Number.isSafeInteger(item.count) &&
            item.count > 0
        ))
    ) {
      return
    }
    return value ?? undefined
  } catch {
    // A malformed local cache cannot block the sidebar.
    return undefined
  }
}

function load(): void {
  if (loaded || typeof window === 'undefined') {
    return
  }
  loaded = true
  try {
    for (const key of Object.keys(window.localStorage)) {
      if (key.startsWith(prefix)) {
        update(key, decode(window.localStorage.getItem(key)))
      }
    }
    window.addEventListener('storage', (event) => {
      if (event.key && unsavedBase.has(event.key)) {
        editChat(event.key, (chat) => chat)
      } else if (event.key?.startsWith(prefix)) {
        update(event.key, decode(window.localStorage.getItem(event.key)))
      }
    })
  } catch {
    // Storage may be unavailable in a restricted browser.
  }
}

// The owner and a sidebar in another window may both edit this chat before either storage event.
function editChat(key: string, edit: (chat?: ChatUnread) => ChatUnread | undefined): void {
  let ran = false
  const commit = (locked = true) => {
    ran = true
    const local = chats.get(key)
    const dirty = unsavedBase.has(key)
    let stored = dirty ? unsavedBase.get(key) : local
    try {
      stored = decode(window.localStorage.getItem(key)) ?? stored
    } catch {
      // Don't overwrite a record we couldn't read.
      locked = false
    }
    const current =
      dirty && local && stored
        ? mergeUnsavedReplies(unsavedBase.get(key), local, stored)
        : (stored ?? local)
    const next = edit(current)
    if (next && (dirty || next !== current)) {
      unsavedBase.set(key, stored)
      if (locked) {
        try {
          window.localStorage.setItem(key, JSON.stringify(next))
          unsavedBase.delete(key)
        } catch {
          // Reconcile with other windows on the next edit or storage event.
        }
      }
    }
    update(key, next)
    return next !== current
  }
  if (typeof navigator === 'undefined' || (!navigator.locks && typeof indexedDB === 'undefined')) {
    commit()
    return
  }
  void withBotStorageLock(key, () => commit()).catch(() => {
    // An IndexedDB transaction can also abort after the callback has already run.
    if (!ran) {
      commit(false)
    }
  })
}

export function recordBotReplies(
  host: string,
  row: string,
  completion: AgentSessionTurnCompletion,
  room?: string,
  viewed?: AgentJournalCursor
): void {
  load()
  const key = keyOf(host, completion.sessionId)
  editChat(key, (chat) => {
    const prior = room ? undefined : frontiers.get(key)
    const epoch = completion.journalCursor?.epoch
    const seen =
      prior &&
      prior.epoch === epoch &&
      (viewed?.epoch !== epoch || prior.sequence > viewed.sequence)
        ? prior
        : viewed
    return receiveReplies(chat, row, room, completion, seen)
  })
}

export function readBotChat(
  host: string,
  session: string,
  cursor: AgentJournalCursor,
  current = false
): void {
  load()
  const key = keyOf(host, session)
  const prior = frontiers.get(key)
  const chat = chats.get(key)
  if (chat?.room || chat?.retired?.includes(cursor.epoch)) {
    return
  }
  if (!prior || (prior.epoch === cursor.epoch ? cursor.sequence > prior.sequence : current)) {
    frontiers.set(key, cursor)
  }
  if (!chat || readReplies(chat, cursor, current) !== chat) {
    editChat(key, (latest) =>
      latest && !latest.room ? readReplies(latest, cursor, current) : latest
    )
  }
}

export function readBotRoomMember(
  host: string,
  session: string,
  room: string,
  cursor: AgentJournalCursor,
  shown: ReadonlySet<string>
): void {
  const key = keyOf(host, session)
  const chat = chats.get(key)
  if (chat?.room === room && readRoomReplies(chat, cursor, shown) !== chat) {
    editChat(key, (latest) =>
      latest?.room === room ? readRoomReplies(latest, cursor, shown) : latest
    )
  }
}

export function readBotRow(row: string): void {
  load()
  for (const [key, chat] of chats) {
    if (row === chat.row && chat.pending.length) {
      // Mark only what this window saw, even if another reply wins the lock.
      const cursor = { epoch: chat.epoch, sequence: chat.last }
      editChat(key, (latest) => (latest?.row === row ? readReplies(latest, cursor) : latest))
    }
  }
}

function subscribe(notify: () => void): () => void {
  listeners.add(notify)
  return () => listeners.delete(notify)
}

function useBotBadgesEnabled(): boolean {
  return useAppStoreKey('botSidebarView', (view) => view?.showUnreadMessageCounts === true)
}

export type BotTabTarget = { host: string; session: string } | { row: string; room: string }

export function useBotTabUnread(target: BotTabTarget): boolean {
  const enabled = useBotBadgesEnabled()
  return useSyncExternalStore(subscribe, () => {
    if (!enabled) {
      return false
    }
    load()
    if ('room' in target) {
      return (roomTotals.get(roomKey(target.row, target.room)) ?? 0) > 0
    }
    const chat = chats.get(keyOf(target.host, target.session))
    return !!chat && !chat.room && chat.pending.length > 0
  })
}

export function useBotMessageCount(row: string, room?: string): number {
  const enabled = useBotBadgesEnabled()
  return useSyncExternalStore(subscribe, () => {
    if (!room && !enabled) {
      return 0
    }
    load()
    return room ? (roomTotals.get(roomKey(row, room)) ?? 0) : (totals.get(row) ?? 0)
  })
}

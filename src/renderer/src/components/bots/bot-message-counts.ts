import { useSyncExternalStore } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { AgentSessionTurnCompletion } from '../../../../shared/agent-session/view/agent-session-turn-completion-wire'
import { chatUnreadCount, readReplies, receiveReplies, type ChatUnread } from './bot-message-unread'

// One key per host/chat keeps windows from overwriting other chats. No transcript text is stored.
const prefix = 'orca.bot-unread.v1:'
const keyOf = (host: string, session: string) => prefix + JSON.stringify([host, session])
const chats = new Map<string, ChatUnread>()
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

function restore(key: string, raw: string | null): void {
  if (!key.startsWith(prefix)) {
    return
  }
  try {
    const value: ChatUnread | null = raw ? JSON.parse(raw) : null
    if (
      value &&
      (typeof value.row !== 'string' ||
        typeof value.epoch !== 'string' ||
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
    update(key, value ?? undefined)
  } catch {
    // A malformed local cache cannot block the sidebar.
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
        restore(key, window.localStorage.getItem(key))
      }
    }
    window.addEventListener('storage', (event) => {
      if (event.key?.startsWith(prefix)) {
        restore(event.key, window.localStorage.getItem(event.key))
      }
    })
  } catch {
    // Storage may be unavailable in a restricted browser.
  }
}

function save(key: string, next: ChatUnread | undefined): void {
  if (!next || chats.get(key) === next) {
    return
  }
  update(key, next)
  try {
    window.localStorage.setItem(key, JSON.stringify(next))
  } catch {
    // Keep session counts when persistent storage is full.
  }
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
  save(key, receiveReplies(chats.get(key), row, room, completion, viewed))
}

export function readBotChat(host: string, session: string, cursor: AgentJournalCursor): void {
  load()
  const key = keyOf(host, session)
  const chat = chats.get(key)
  if (chat && !chat.room) {
    save(key, readReplies(chat, cursor))
  }
}

export function readBotRow(row: string, room?: string): void {
  load()
  for (const [key, chat] of chats) {
    if (row === chat.row && (!room || room === chat.room)) {
      save(key, readReplies(chat))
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

export function useBotMessageCount(row: string, includeHidden = false): number {
  const enabled = useBotBadgesEnabled()
  return useSyncExternalStore(subscribe, () => {
    if (!includeHidden && !enabled) {
      return 0
    }
    load()
    return totals.get(row) ?? 0
  })
}

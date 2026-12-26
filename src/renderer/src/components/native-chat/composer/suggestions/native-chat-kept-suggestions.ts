// Suggested prompts each chat keeps after its composer stops showing them, in this window's memory only.

import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  nativeChatPromptSuggestionKeep,
  nativeChatShowsPromptSuggestions,
  type NativeChatPromptSuggestionKeep
} from '#shared/native-chat/settings/native-chat-appearance-settings'
import type { AgentSessionPromptSuggestion } from '#shared/agent-session/agent-session-wire'

export type NativeChatKeptSuggestion = AgentSessionPromptSuggestion & {
  /** Messages the user sent in this chat since the suggestion arrived. */
  readonly sends: number
}

type KeptSuggestions = {
  /** Newest first. */
  readonly items: readonly NativeChatKeptSuggestion[]
  /** The host restates its latest suggestion on every reopen; one already taken must not return. */
  readonly latestId: string | null
  /** A dismissed suggestion also leaves the empty message box, where the host still offers it. */
  readonly dismissedId: string | null
  /** The journal the items belong to; most rewinds replace it. */
  readonly epoch: string | null
}

const MAX_PER_CHAT = 3
const MAX_CHATS = 30
const MAX_REMEMBERED_CHATS = 300
const NONE: KeptSuggestions = { items: [], latestId: null, dismissedId: null, epoch: null }

const chats = new Map<string, KeptSuggestions>()
const listeners = new Map<string, Set<() => void>>()
let stopWatchingKeep: (() => void) | null = null

function notify(scopeKey: string): void {
  for (const listener of listeners.get(scopeKey) ?? []) {
    listener()
  }
}

function write(scopeKey: string, next: KeptSuggestions): void {
  chats.delete(scopeKey)
  chats.set(scopeKey, next)
  const holding = [...chats].filter(([, kept]) => kept.items.length > 0)
  const evicted = holding.slice(0, Math.max(0, holding.length - MAX_CHATS)).map(([key]) => key)
  for (const key of evicted) {
    // The ids stay, or the host restating a handled suggestion would bring it back.
    chats.set(key, { ...readNativeChatKeptSuggestions(key), items: [] })
  }
  if (chats.size > MAX_REMEMBERED_CHATS) {
    const empty = [...chats].filter(([, kept]) => kept.items.length === 0)
    // A chat with no ids goes first: only ids stop the host restating a handled suggestion.
    const oldest = empty.find(([, kept]) => kept.latestId === null) ?? empty[0]
    chats.delete(oldest[0])
  }
  for (const key of [scopeKey, ...evicted]) {
    notify(key)
  }
}

/** Removes rather than hides, in every chat, so raising the setting again brings nothing back. */
function expireOnLoweredKeep(): void {
  const { settings } = useAppStore.getState()
  if (!settings) {
    return
  }
  const keep = nativeChatPromptSuggestionKeep(settings)
  for (const [key, kept] of chats) {
    const items = kept.items.filter((item) => keep === 'never' || item.sends < keep)
    if (items.length < kept.items.length) {
      chats.set(key, { ...kept, items })
      notify(key)
    }
  }
}

export function readNativeChatKeptSuggestions(scopeKey: string): KeptSuggestions {
  return chats.get(scopeKey) ?? NONE
}

export function keepNativeChatSuggestion(
  scopeKey: string,
  suggestion: AgentSessionPromptSuggestion,
  /** The journal shown: the cap may have dropped the entry that recorded it. */
  epoch: string | null = null
): void {
  const kept = readNativeChatKeptSuggestions(scopeKey)
  if (kept.latestId === suggestion.id) {
    return
  }
  stopWatchingKeep ??= subscribeAppStoreKeys(['settings'], expireOnLoweredKeep)
  const others = kept.items.filter((item) => item.text !== suggestion.text)
  write(scopeKey, {
    ...kept,
    items: [{ ...suggestion, sends: 0 }, ...others].slice(0, MAX_PER_CHAT),
    latestId: suggestion.id,
    epoch: kept.epoch ?? epoch
  })
}

/** The user sent a message: one sent as is was used, and one that has now seen `keep` sends goes. */
export function ageNativeChatKeptSuggestions(
  scopeKey: string,
  sentText: string,
  keep: NativeChatPromptSuggestionKeep
): void {
  const kept = readNativeChatKeptSuggestions(scopeKey)
  if (kept.items.length === 0) {
    return
  }
  const sent = sentText.trim()
  write(scopeKey, {
    ...kept,
    items: kept.items
      .filter((item) => item.text !== sent)
      .map((item) => ({ ...item, sends: item.sends + 1 }))
      .filter((item) => keep === 'never' || item.sends < keep)
  })
}

/** The suggestion went into the draft. */
export function takeNativeChatKeptSuggestion(scopeKey: string, text: string): void {
  const kept = readNativeChatKeptSuggestions(scopeKey)
  if (kept.items.some((item) => item.text === text)) {
    write(scopeKey, { ...kept, items: kept.items.filter((item) => item.text !== text) })
  }
}

export function dismissNativeChatKeptSuggestion(scopeKey: string, id: string): void {
  const kept = readNativeChatKeptSuggestions(scopeKey)
  write(scopeKey, {
    ...kept,
    items: kept.items.filter((item) => item.id !== id),
    // The host only ever offers its latest, so dismissing an older one must not undo that.
    dismissedId: id === kept.latestId ? id : kept.dismissedId
  })
}

/** Drops what the conversation suggested before it was cleared or its journal was replaced. */
export function followNativeChatConversation(
  scopeKey: string,
  epoch: string,
  cleared: boolean
): void {
  const kept = readNativeChatKeptSuggestions(scopeKey)
  if (cleared || kept.epoch !== epoch) {
    const replaced = cleared || kept.epoch !== null
    write(scopeKey, { ...kept, items: replaced ? [] : kept.items, epoch })
  }
}

/** The host confirmed a rewind, which can keep the journal. */
export function clearNativeChatKeptSuggestions(scopeKey: string): void {
  const kept = readNativeChatKeptSuggestions(scopeKey)
  if (kept.items.length > 0) {
    write(scopeKey, { ...kept, items: [] })
  }
}

export function useNativeChatKeptSuggestions(scopeKey: string): KeptSuggestions {
  const subscribe = useCallback(
    (listener: () => void) => {
      const scoped = listeners.get(scopeKey) ?? new Set()
      listeners.set(scopeKey, scoped.add(listener))
      return () => {
        scoped.delete(listener)
        if (scoped.size === 0 && listeners.get(scopeKey) === scoped) {
          listeners.delete(scopeKey)
        }
      }
    },
    [scopeKey]
  )
  return useSyncExternalStore(subscribe, () => readNativeChatKeptSuggestions(scopeKey))
}

/** Keeps what the host suggests now; null once the user dismissed it. */
export function useKeepNativeChatSuggestion(
  scopeKey: string,
  hostSuggestion: AgentSessionPromptSuggestion | null,
  /** The journal shown, null until read, and the live `/clear`s this view has seen in it. */
  conversation: { epoch: string | null; clears: number }
): AgentSessionPromptSuggestion | null {
  // Turned off while one shows: the read restarts without asking, and this hides what it held.
  const shows = useAppStoreKey('settings', nativeChatShowsPromptSuggestions)
  const suggestion = shows ? hostSuggestion : null
  const { dismissedId } = useNativeChatKeptSuggestions(scopeKey)
  const { epoch, clears } = conversation
  const seen = useRef({ epoch, clears })
  useEffect(() => {
    const cleared = seen.current.epoch === epoch && clears > seen.current.clears
    seen.current = { epoch, clears }
    if (epoch !== null) {
      followNativeChatConversation(scopeKey, epoch, cleared)
    }
  }, [scopeKey, epoch, clears])
  useEffect(() => {
    if (suggestion) {
      keepNativeChatSuggestion(scopeKey, suggestion, epoch)
    }
  }, [scopeKey, suggestion, epoch])
  return suggestion?.id === dismissedId ? null : suggestion
}

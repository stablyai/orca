// Suggested prompts each chat keeps after its composer stops showing them, in this window's memory only.

import { useCallback, useEffect, useSyncExternalStore } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { nativeChatShowsPromptSuggestions } from '../../../../../../shared/native-chat/settings/native-chat-appearance-settings'
import type { AgentSessionPromptSuggestion } from '../../../../../../shared/agent-session/agent-session-wire'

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
}

const MAX_PER_CHAT = 3
const MAX_CHATS = 30
const NONE: KeptSuggestions = { items: [], latestId: null, dismissedId: null }

const chats = new Map<string, KeptSuggestions>()
const listeners = new Map<string, Set<() => void>>()

function write(scopeKey: string, next: KeptSuggestions): void {
  chats.delete(scopeKey)
  chats.set(scopeKey, next)
  const evicted = [...chats.keys()].slice(0, Math.max(0, chats.size - MAX_CHATS))
  for (const key of evicted) {
    chats.delete(key)
  }
  for (const key of [scopeKey, ...evicted]) {
    for (const listener of listeners.get(key) ?? []) {
      listener()
    }
  }
}

export function readNativeChatKeptSuggestions(scopeKey: string): KeptSuggestions {
  return chats.get(scopeKey) ?? NONE
}

export function keepNativeChatSuggestion(
  scopeKey: string,
  suggestion: AgentSessionPromptSuggestion
): void {
  const kept = readNativeChatKeptSuggestions(scopeKey)
  if (kept.latestId === suggestion.id) {
    return
  }
  const others = kept.items.filter((item) => item.text !== suggestion.text)
  write(scopeKey, {
    ...kept,
    items: [{ ...suggestion, sends: 0 }, ...others].slice(0, MAX_PER_CHAT),
    latestId: suggestion.id
  })
}

/** The user sent a message: every kept suggestion ages by one, and one sent as is was used. */
export function ageNativeChatKeptSuggestions(scopeKey: string, sentText: string): void {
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
    dismissedId: id
  })
}

/** The conversation they followed is gone (cleared or rewound). */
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
  hostSuggestion: AgentSessionPromptSuggestion | null
): AgentSessionPromptSuggestion | null {
  // Turned off while one shows: the read restarts without asking, and this hides what it held.
  const shows = useAppStoreKey('settings', nativeChatShowsPromptSuggestions)
  const suggestion = shows ? hostSuggestion : null
  const { dismissedId } = useNativeChatKeptSuggestions(scopeKey)
  useEffect(() => {
    if (suggestion) {
      keepNativeChatSuggestion(scopeKey, suggestion)
    }
  }, [scopeKey, suggestion])
  return suggestion?.id === dismissedId ? null : suggestion
}

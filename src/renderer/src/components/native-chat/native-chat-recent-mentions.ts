import { useState } from 'react'
import {
  CLOSED_MENTION_RECENCY_SNAPSHOT,
  buildNativeChatMentionRecencySnapshot,
  mergeNativeChatMentionRecencyMaps,
  parseNativeChatMentionRecency,
  recordNativeChatMentionRecencyEntry,
  serializeNativeChatMentionRecency,
  transitionNativeChatMentionRecencySnapshot,
  type NativeChatMentionRecencyKind,
  type NativeChatMentionRecencyMap,
  type NativeChatMentionRecencySnapshot
} from '#shared/native-chat/input/native-chat-mention-recency'

// Persisted user-only interaction recency (direct bot chat sends and `@` picks), shared across windows.
export const NATIVE_CHAT_RECENT_MENTIONS_STORAGE_KEY = 'orca.nativeChat.recentMentions'

let fallbackCache: NativeChatMentionRecencyMap = {}
let unpersistedCache: NativeChatMentionRecencyMap = {}

function readStorageMap(): NativeChatMentionRecencyMap {
  let raw: string | null
  try {
    raw = localStorage.getItem(NATIVE_CHAT_RECENT_MENTIONS_STORAGE_KEY)
  } catch {
    // Storage unavailable or blocked: keep the in-memory recency for this session.
    return fallbackCache
  }
  let parsed: NativeChatMentionRecencyMap = {}
  if (raw) {
    try {
      parsed = parseNativeChatMentionRecency(JSON.parse(raw))
    } catch {
      // Corrupt JSON degrades cleanly to empty rather than throwing or reviving stale cache.
      parsed = {}
    }
  }
  const merged = mergeNativeChatMentionRecencyMaps(parsed, unpersistedCache)
  fallbackCache = merged
  return merged
}

export function readNativeChatMentionRecency(): NativeChatMentionRecencyMap {
  return readStorageMap()
}

function recordInteraction(key: string, kind: NativeChatMentionRecencyKind, at = Date.now()): void {
  // Always read fresh from localStorage before writing so concurrent windows never clobber each other.
  const current = readStorageMap()
  const next = recordNativeChatMentionRecencyEntry(current, key, kind, at)
  if (next === current) {
    return
  }
  fallbackCache = next
  try {
    localStorage.setItem(
      NATIVE_CHAT_RECENT_MENTIONS_STORAGE_KEY,
      serializeNativeChatMentionRecency(next)
    )
    unpersistedCache = {}
  } catch {
    // Storage full or blocked: keep unpersisted writes so subsequent reads retain them.
    unpersistedCache = recordNativeChatMentionRecencyEntry(unpersistedCache, key, kind, at)
  }
}

export function recordNativeChatRecentMention(key: string, at?: number): void {
  recordInteraction(key, 'mentioned', at)
}

export function recordNativeChatRecentChat(key: string, at?: number): void {
  recordInteraction(key, 'chatted', at)
}

export function resetNativeChatMentionRecencyForTest(): void {
  fallbackCache = {}
  unpersistedCache = {}
}

/** Snapshots recency and reference clock once when `@` opens; stays fixed while open so live updates never shift rows. */
export function useNativeChatMentionRecencySnapshot(
  sessionKey: string | null
): NativeChatMentionRecencySnapshot {
  const [snapshot, setSnapshot] = useState<NativeChatMentionRecencySnapshot>(() =>
    sessionKey === null
      ? CLOSED_MENTION_RECENCY_SNAPSHOT
      : buildNativeChatMentionRecencySnapshot(readStorageMap(), Date.now(), sessionKey)
  )
  let current = snapshot
  if (snapshot.sessionKey !== sessionKey) {
    current = transitionNativeChatMentionRecencySnapshot(snapshot, sessionKey, readStorageMap)
    setSnapshot(current)
  }
  return current
}

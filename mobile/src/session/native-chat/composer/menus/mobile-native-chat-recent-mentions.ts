import { useSyncExternalStore } from 'react'
import {
  persistMirrored,
  readMirroredKeyOrStore,
  subscribeMirroredKey
} from '../../../../storage/mirrored-storage-keys'

// The last few bots picked from `@` in any chat or item comment box on this device, newest first.
const STORAGE_KEY = 'orca:nativeChat:recentMentions'
const LIMIT = 5
const EMPTY: readonly string[] = []

let recent: readonly string[] = EMPTY
let loading: Promise<void> | null = null
const listeners = new Set<() => void>()

function notify(): void {
  for (const listener of listeners) {
    listener()
  }
}

function mergeRecent(head: readonly string[], tail: readonly string[]): readonly string[] {
  const seen = new Set<string>()
  const next: string[] = []
  for (const entry of [...head, ...tail]) {
    if (entry.length > 0 && !seen.has(entry)) {
      seen.add(entry)
      next.push(entry)
      if (next.length === LIMIT) {
        break
      }
    }
  }
  return next
}

function parseStored(raw: string | null): readonly string[] {
  if (!raw) {
    return EMPTY
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      return EMPTY
    }
    return mergeRecent(
      parsed.filter((entry): entry is string => typeof entry === 'string'),
      EMPTY
    )
  } catch {
    return EMPTY
  }
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((entry, index) => entry === b[index])
}

function load(): void {
  loading ??= readMirroredKeyOrStore(STORAGE_KEY)
    .then((raw) => {
      const stored = parseStored(raw)
      if (stored.length === 0) {
        return
      }
      const hadEarlyPicks = recent.length > 0
      // Early picks made before hydration finishes lead stored entries.
      const merged = mergeRecent(recent, stored)
      if (!sameList(merged, recent)) {
        recent = merged
        if (hadEarlyPicks) {
          void persistMirrored(STORAGE_KEY, JSON.stringify(merged)).catch(() => {})
        }
        notify()
      }
    })
    .catch(() => {})
}

// A page's pick lands in the app's mirror; adopt it so a later native pick doesn't overwrite it.
subscribeMirroredKey(STORAGE_KEY, (raw, source) => {
  if (source !== 'page') {
    return
  }
  const stored = parseStored(raw)
  if (!sameList(stored, recent)) {
    recent = stored
    notify()
  }
})

function subscribe(listener: () => void): () => void {
  load()
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

const readSnapshot = (): readonly string[] => recent

export function recordMobileNativeChatRecentMention(botKey: string): void {
  if (botKey.length === 0) {
    return
  }
  load()
  const next = mergeRecent([botKey], recent)
  if (sameList(next, recent)) {
    return
  }
  recent = next
  notify()
  void persistMirrored(STORAGE_KEY, JSON.stringify(next)).catch(() => {
    // Storage full or blocked: the order still holds in memory for this session.
  })
}

export function useMobileNativeChatRecentMentions(): readonly string[] {
  return useSyncExternalStore(subscribe, readSnapshot, () => EMPTY)
}

export function resetMobileNativeChatRecentMentionsForTests(): void {
  recent = EMPTY
  loading = null
  listeners.clear()
}

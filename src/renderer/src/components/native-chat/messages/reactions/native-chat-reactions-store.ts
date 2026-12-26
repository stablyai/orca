import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'
import { NativeChatVisualOwnerContext } from '../../media/visuals/native-chat-visual-owner'

const STORAGE_KEY = 'orca.nativeChat.messageReactions.v1'
const DEFAULT_SCOPE = 'default'
const MAX_REACTIONS_PER_MESSAGE = 12
const MAX_STORED_MESSAGES = 500
const EMPTY: readonly string[] = []

export const QUICK_REACTION_EMOJIS = ['👍', '👎', '❗', '❤️', '👀', '🔥'] as const

type ScopeReactionMap = Map<string, string[]>
type StoredReactionMap = Map<string, ScopeReactionMap>

/** Conversation scope for message reactions, provided by NativeChatSurface. */
export const NativeChatReactionScopeContext = createContext<string | null>(null)

const listeners = new Set<() => void>()
let lastObservedStorageRaw: string | null | undefined
let cachedStore: StoredReactionMap = new Map()
const snapshotCache = new Map<string, readonly string[]>()

function stripVariationSelector(value: string): string {
  return value.replaceAll('\ufe0f', '')
}

function normalizeReactionEmoji(emoji: string): string {
  return emoji.trim()
}

export function reactionEmojiKey(emoji: string): string {
  return stripVariationSelector(normalizeReactionEmoji(emoji))
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function sanitizeStore(parsed: unknown): StoredReactionMap {
  const result: StoredReactionMap = new Map()
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return result
  }
  for (const [scopeKey, messages] of Object.entries(parsed)) {
    if (!messages || typeof messages !== 'object' || Array.isArray(messages)) {
      continue
    }
    const cleanMessages: ScopeReactionMap = new Map()
    for (const [messageId, emojis] of Object.entries(messages)) {
      if (!isStringArray(emojis)) {
        continue
      }
      const deduped: string[] = []
      const seen = new Set<string>()
      for (const raw of emojis) {
        const normalized = normalizeReactionEmoji(raw)
        if (!normalized) {
          continue
        }
        const key = reactionEmojiKey(normalized)
        if (seen.has(key)) {
          continue
        }
        seen.add(key)
        deduped.push(normalized)
        if (deduped.length >= MAX_REACTIONS_PER_MESSAGE) {
          break
        }
      }
      if (deduped.length > 0) {
        cleanMessages.set(messageId, deduped)
      }
    }
    if (cleanMessages.size > 0) {
      result.set(scopeKey, cleanMessages)
    }
  }
  return result
}

function serializeStore(store: StoredReactionMap): string | null {
  if (store.size === 0) {
    return null
  }
  const plain: Record<string, Record<string, string[]>> = {}
  for (const [scopeKey, messages] of store) {
    const scopeObj: Record<string, string[]> = {}
    for (const [messageId, emojis] of messages) {
      scopeObj[messageId] = emojis
    }
    plain[scopeKey] = scopeObj
  }
  return JSON.stringify(plain)
}

function readRawStorage(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY)
  } catch {
    return null
  }
}

function readStore(): StoredReactionMap {
  const raw = readRawStorage()
  if (raw === lastObservedStorageRaw) {
    return cachedStore
  }
  lastObservedStorageRaw = raw
  snapshotCache.clear()
  if (!raw) {
    cachedStore = new Map()
    return cachedStore
  }
  try {
    cachedStore = sanitizeStore(JSON.parse(raw))
  } catch {
    cachedStore = new Map()
  }
  return cachedStore
}

function pruneExcessMessages(store: StoredReactionMap): void {
  const entries: { scopeKey: string; messageId: string }[] = []
  for (const [scopeKey, messages] of store) {
    for (const messageId of messages.keys()) {
      entries.push({ scopeKey, messageId })
    }
  }
  const excess = entries.length - MAX_STORED_MESSAGES
  for (let i = 0; i < excess; i++) {
    const entry = entries[i]
    if (!entry) {
      break
    }
    const scope = store.get(entry.scopeKey)
    if (!scope) {
      continue
    }
    scope.delete(entry.messageId)
    if (scope.size === 0) {
      store.delete(entry.scopeKey)
    }
  }
}

function writeStore(next: StoredReactionMap): void {
  pruneExcessMessages(next)
  const serialized = serializeStore(next)
  cachedStore = next
  snapshotCache.clear()
  try {
    if (serialized === null) {
      localStorage.removeItem(STORAGE_KEY)
    } else {
      localStorage.setItem(STORAGE_KEY, serialized)
    }
  } catch {
    // Storage full or blocked: reactions still hold in memory for this session.
  }
  // Track what storage actually holds so a failed write does not roll back in-memory state.
  lastObservedStorageRaw = readRawStorage()
  for (const listener of listeners) {
    listener()
  }
}

function cloneStore(store: StoredReactionMap): StoredReactionMap {
  const copy: StoredReactionMap = new Map()
  for (const [scopeKey, messages] of store) {
    const scopeCopy: ScopeReactionMap = new Map()
    for (const [messageId, emojis] of messages) {
      scopeCopy.set(messageId, [...emojis])
    }
    copy.set(scopeKey, scopeCopy)
  }
  return copy
}

export function getNativeChatMessageReactions(
  scopeKey: string,
  messageId: string
): readonly string[] {
  const store = readStore()
  const cacheKey = `${scopeKey}\0${messageId}`
  const cached = snapshotCache.get(cacheKey)
  if (cached) {
    return cached
  }
  const reactions = store.get(scopeKey)?.get(messageId)
  const snapshot = reactions && reactions.length > 0 ? reactions : EMPTY
  snapshotCache.set(cacheKey, snapshot)
  return snapshot
}

export function toggleNativeChatMessageReaction(
  scopeKey: string,
  messageId: string,
  emoji: string
): void {
  const normalized = normalizeReactionEmoji(emoji)
  if (!normalized || !messageId) {
    return
  }
  const targetKey = reactionEmojiKey(normalized)
  const next = cloneStore(readStore())
  const scope = next.get(scopeKey) ?? new Map<string, string[]>()
  const current = scope.get(messageId) ?? []
  const existingIndex = current.findIndex((entry) => reactionEmojiKey(entry) === targetKey)

  if (existingIndex !== -1) {
    const updated = current.filter((_, index) => index !== existingIndex)
    if (updated.length > 0) {
      scope.set(messageId, updated)
      next.set(scopeKey, scope)
    } else {
      scope.delete(messageId)
      if (scope.size === 0) {
        next.delete(scopeKey)
      } else {
        next.set(scopeKey, scope)
      }
    }
  } else {
    if (current.length >= MAX_REACTIONS_PER_MESSAGE) {
      return
    }
    scope.set(messageId, [...current, normalized])
    next.set(scopeKey, scope)
  }

  writeStore(next)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  const onStorage = (event: StorageEvent): void => {
    if (event.key === STORAGE_KEY || event.key === null) {
      lastObservedStorageRaw = undefined
      snapshotCache.clear()
      listener()
    }
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

export function useNativeChatReactionScope(): string {
  const surfaceScope = useContext(NativeChatReactionScopeContext)
  const visualOwner = useContext(NativeChatVisualOwnerContext)
  return surfaceScope ?? visualOwner?.sessionId ?? DEFAULT_SCOPE
}

export function useNativeChatMessageReactions(messageId: string | undefined): readonly string[] {
  const scopeKey = useNativeChatReactionScope()
  const getSnapshot = useCallback(
    () => (messageId ? getNativeChatMessageReactions(scopeKey, messageId) : EMPTY),
    [messageId, scopeKey]
  )
  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY)
}

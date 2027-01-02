import { createContext, useCallback, useContext, useSyncExternalStore } from 'react'
import { NativeChatVisualOwnerContext } from '@/lib/agent-session/tab-identity/native-chat-visual-owner'

const STORAGE_KEY = 'orca.nativeChat.messageReactions.v1'
const ORDER_STORAGE_KEY = 'orca.nativeChat.messageReactions.order.v1'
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
/** Set when a write fails: the reactions and order this window shows but storage does not hold yet. */
let unsavedStore: StoredReactionMap | null = null
/** Messages this window added a reaction to while its writes fail, in the order of those additions. */
let unsavedAdditionOrder: string[] = []
/** Emoji edits of this window that a later save from another window already carried out. */
const supersededEdits = new Set<string>()
const snapshotCache = new Map<string, readonly string[]>()
/** Reacted messages across every scope, oldest reaction first, so the size cap evicts by age. */
let messageOrder: string[] = []

function messageOrderKey(scopeKey: string, messageId: string): string {
  return `${scopeKey}\0${messageId}`
}

/** Reactions and their eviction order share one record, so a write keeps both or neither.
 *  Records saved by the earlier two-key format are still read. */
function readStoredRecord(raw: string | null): { reactions: unknown; order: string[] } {
  let parsed: unknown = null
  try {
    parsed = raw ? JSON.parse(raw) : null
  } catch {
    parsed = null
  }
  if (
    parsed &&
    typeof parsed === 'object' &&
    !Array.isArray(parsed) &&
    (parsed as { version?: unknown }).version === 2
  ) {
    const record = parsed as { reactions?: unknown; order?: unknown }
    return {
      reactions: record.reactions ?? null,
      order: isStringArray(record.order) ? record.order : []
    }
  }
  try {
    const order: unknown = JSON.parse(localStorage.getItem(ORDER_STORAGE_KEY) ?? '[]')
    return { reactions: parsed, order: isStringArray(order) ? order : [] }
  } catch {
    return { reactions: parsed, order: [] }
  }
}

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

function sameReactions(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
): boolean {
  if (!a || !b) {
    return !a?.length && !b?.length
  }
  return a.length === b.length && a.every((emoji, index) => emoji === b[index])
}

/** Lays this window's unsaved edits over what storage holds now, so a save from another
 *  window does not drop a reaction this window showed but could not save. */
function replayUnsavedEdits(stored: StoredReactionMap, storedOrder: string[]): void {
  if (!unsavedStore) {
    return
  }
  const base = sanitizeStore(readStoredRecord(unsavedBaseRaw).reactions)
  const keys = new Set<string>()
  for (const source of [base, unsavedStore]) {
    for (const [scopeKey, messages] of source) {
      for (const messageId of messages.keys()) {
        keys.add(messageOrderKey(scopeKey, messageId))
      }
    }
  }
  const replayedAdditions = new Set<string>()
  for (const key of keys) {
    const split = key.indexOf('\0')
    const scopeKey = key.slice(0, split)
    const messageId = key.slice(split + 1)
    const before = base.get(scopeKey)?.get(messageId) ?? []
    const wanted = unsavedStore.get(scopeKey)?.get(messageId) ?? []
    if (sameReactions(before, wanted)) {
      continue
    }
    // Replay only this window's emoji additions and removals, so reactions another
    // window saved on the same message in the meantime stay.
    const beforeKeys = new Set(before.map(reactionEmojiKey))
    const wantedKeys = new Set(wanted.map(reactionEmojiKey))
    const removed = new Set([...beforeKeys].filter((emoji) => !wantedKeys.has(emoji)))
    const added = wanted.filter((emoji) => !beforeKeys.has(reactionEmojiKey(emoji)))
    const current = stored.get(scopeKey)?.get(messageId) ?? []
    const currentKeys = new Set(current.map(reactionEmojiKey))
    // An edit that storage already reflects was carried out by a later save from
    // another window, so it stops being pending and is not replayed again later.
    for (const emoji of Array.from(removed)) {
      const edit = `${key}\0remove\0${emoji}`
      if (supersededEdits.has(edit) || !currentKeys.has(emoji)) {
        supersededEdits.add(edit)
        removed.delete(emoji)
      }
    }
    const pendingAdded = added.filter((emoji) => {
      const emojiKey = reactionEmojiKey(emoji)
      const edit = `${key}\0add\0${emojiKey}`
      if (supersededEdits.has(edit) || currentKeys.has(emojiKey)) {
        supersededEdits.add(edit)
        return false
      }
      return true
    })
    const merged = current.filter((emoji) => !removed.has(reactionEmojiKey(emoji)))
    const mergedKeys = new Set(merged.map(reactionEmojiKey))
    let inserted = false
    for (const emoji of pendingAdded) {
      if (!mergedKeys.has(reactionEmojiKey(emoji)) && merged.length < MAX_REACTIONS_PER_MESSAGE) {
        merged.push(emoji)
        mergedKeys.add(reactionEmojiKey(emoji))
        inserted = true
      }
    }
    if (inserted) {
      replayedAdditions.add(key)
    }
    const scope = stored.get(scopeKey) ?? new Map<string, string[]>()
    if (merged.length > 0) {
      scope.set(messageId, merged)
      stored.set(scopeKey, scope)
      // Only a reaction this replay actually inserted makes the message the newest;
      // removing one keeps its age. Inserted additions are ordered below.
      if (!replayedAdditions.has(key) && !storedOrder.includes(key)) {
        storedOrder = [...storedOrder.filter((entry) => entry !== key), key]
      }
    } else {
      scope.delete(messageId)
      if (scope.size === 0) {
        stored.delete(scopeKey)
      } else {
        stored.set(scopeKey, scope)
      }
      storedOrder = storedOrder.filter((entry) => entry !== key)
    }
  }
  // Replay additions in the order this window made them, not in Map order.
  const additionOrder = [
    ...unsavedAdditionOrder.filter((key) => replayedAdditions.has(key)),
    ...[...replayedAdditions].filter((key) => !unsavedAdditionOrder.includes(key))
  ]
  for (const key of additionOrder) {
    storedOrder = [...storedOrder.filter((entry) => entry !== key), key]
  }
  messageOrder = storedOrder
}

let unsavedBaseRaw: string | null = null

/** Drops cached snapshots of messages that no longer hold reactions, so the cache stays bounded. */
function pruneSnapshotCache(store: StoredReactionMap): void {
  for (const cacheKey of snapshotCache.keys()) {
    const split = cacheKey.indexOf('\0')
    if (!store.get(cacheKey.slice(0, split))?.get(cacheKey.slice(split + 1))?.length) {
      snapshotCache.delete(cacheKey)
    }
  }
}

function readStore(): StoredReactionMap {
  const raw = readRawStorage()
  if (raw === lastObservedStorageRaw) {
    return cachedStore
  }
  lastObservedStorageRaw = raw
  const record = readStoredRecord(raw)
  messageOrder = record.order
  cachedStore = sanitizeStore(record.reactions)
  if (unsavedStore) {
    replayUnsavedEdits(cachedStore, [...messageOrder])
  }
  pruneSnapshotCache(cachedStore)
  return cachedStore
}

function pruneExcessMessages(store: StoredReactionMap): void {
  const present = new Map<string, { scopeKey: string; messageId: string }>()
  for (const [scopeKey, messages] of store) {
    for (const messageId of messages.keys()) {
      present.set(messageOrderKey(scopeKey, messageId), { scopeKey, messageId })
    }
  }
  // Messages stored before the order was tracked count as the oldest.
  const tracked = new Set(messageOrder.filter((key) => present.has(key)))
  const ordered = [...[...present.keys()].filter((key) => !tracked.has(key)), ...tracked]
  const excess = ordered.length - MAX_STORED_MESSAGES
  for (let i = 0; i < excess; i++) {
    const entry = present.get(ordered[i] ?? '')
    if (!entry) {
      continue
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
  messageOrder = excess > 0 ? ordered.slice(excess) : ordered
}

function writeStore(next: StoredReactionMap): void {
  pruneExcessMessages(next)
  const serialized = serializeStore(next)
  cachedStore = next
  try {
    if (serialized === null) {
      localStorage.removeItem(STORAGE_KEY)
    } else {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ version: 2, reactions: JSON.parse(serialized), order: messageOrder })
      )
    }
    localStorage.removeItem(ORDER_STORAGE_KEY)
    unsavedStore = null
    unsavedAdditionOrder = []
    supersededEdits.clear()
  } catch {
    // Storage full or blocked: reactions still hold in memory for this session.
    unsavedStore = cloneStore(next)
    unsavedBaseRaw = readRawStorage()
  }
  // Track what storage actually holds so a failed write does not roll back in-memory state.
  lastObservedStorageRaw = readRawStorage()
  pruneSnapshotCache(next)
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
  const reactions = store.get(scopeKey)?.get(messageId)
  if (!reactions || reactions.length === 0) {
    // Unreacted messages share one empty array, so reading them does not grow the cache.
    snapshotCache.delete(cacheKey)
    return EMPTY
  }
  // Keep the previous array when this message's reactions did not change, so its
  // controls do not render again after a toggle on another message.
  const cached = snapshotCache.get(cacheKey)
  if (cached && sameReactions(cached, reactions)) {
    return cached
  }
  snapshotCache.set(cacheKey, reactions)
  return reactions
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
  let addedOrderKey: string | null = null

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
    const orderKey = messageOrderKey(scopeKey, messageId)
    messageOrder = [...messageOrder.filter((key) => key !== orderKey), orderKey]
    addedOrderKey = orderKey
  }

  const wasUnsaved = unsavedStore !== null
  writeStore(next)
  if (addedOrderKey && unsavedStore) {
    if (!wasUnsaved) {
      unsavedAdditionOrder = []
    }
    unsavedAdditionOrder = [
      ...unsavedAdditionOrder.filter((key) => key !== addedOrderKey),
      addedOrderKey
    ]
  }
}

/** One shared storage listener refreshes the store once per cross-window update. */
function onStorage(event: StorageEvent): void {
  if (event.key === STORAGE_KEY || event.key === null) {
    lastObservedStorageRaw = undefined
    for (const listener of listeners) {
      listener()
    }
  }
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener('storage', onStorage)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      window.removeEventListener('storage', onStorage)
    }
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

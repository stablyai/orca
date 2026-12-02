import type { OrchestrationDb } from '../orchestration-db'
import type { MessageType } from '../orchestration-records'

export type CachedAudienceEntry = {
  id: string
  sequence: number
  type: MessageType
}

export type RunMailboxAudienceCache = {
  generationKey: string
  scannedThroughSequence: number
  typedScannedThrough: Map<MessageType, number>
  conversation: Map<string, CachedAudienceEntry>
  orca: Map<string, CachedAudienceEntry>
  pendingRoutedIds: Set<string>
}

// Cap cached mailboxes per database so long-lived processes never accumulate unbounded Run history.
const MAX_CACHED_MAILBOXES_PER_DB = 64

const cachesByDb = new WeakMap<OrchestrationDb, Map<string, RunMailboxAudienceCache>>()

function createEmptyCache(generationKey: string): RunMailboxAudienceCache {
  return {
    generationKey,
    scannedThroughSequence: -1,
    typedScannedThrough: new Map(),
    conversation: new Map(),
    orca: new Map(),
    pendingRoutedIds: new Set()
  }
}

export function getRunMailboxAudienceCache(
  db: OrchestrationDb,
  mailboxHandle: string,
  generationKey: string
): RunMailboxAudienceCache {
  let byMailbox = cachesByDb.get(db)
  if (!byMailbox) {
    byMailbox = new Map()
    cachesByDb.set(db, byMailbox)
  }
  const existing = byMailbox.get(mailboxHandle)
  if (existing && existing.generationKey === generationKey) {
    // Refresh LRU order.
    byMailbox.delete(mailboxHandle)
    byMailbox.set(mailboxHandle, existing)
    return existing
  }
  const fresh = createEmptyCache(generationKey)
  byMailbox.delete(mailboxHandle)
  byMailbox.set(mailboxHandle, fresh)
  if (byMailbox.size > MAX_CACHED_MAILBOXES_PER_DB) {
    const oldest = byMailbox.keys().next().value
    if (oldest !== undefined) {
      byMailbox.delete(oldest)
    }
  }
  return fresh
}

/** Record older-sequence messages routed into a Run mailbox so cached readers inspect only those IDs. */
export function noteRoutedMessagesToRunMailbox(
  db: OrchestrationDb,
  mailboxHandle: string,
  ids: readonly string[]
): void {
  if (ids.length === 0 || !mailboxHandle.startsWith('run:')) {
    return
  }
  const cache = cachesByDb.get(db)?.get(mailboxHandle)
  if (!cache) {
    return
  }
  for (const id of ids) {
    cache.pendingRoutedIds.add(id)
  }
}

/** Reset a cached Run mailbox in-place when bulk routing moves unknown message IDs into it. */
export function resetRunMailboxAudienceCache(db: OrchestrationDb, mailboxHandle: string): void {
  const cache = cachesByDb.get(db)?.get(mailboxHandle)
  if (!cache) {
    return
  }
  cache.scannedThroughSequence = -1
  cache.typedScannedThrough.clear()
  cache.conversation.clear()
  cache.orca.clear()
  cache.pendingRoutedIds.clear()
}

/** Evict consumed message IDs immediately on mark-read so caches never retain read history. */
export function pruneReadMessagesFromAudienceCache(
  db: OrchestrationDb,
  ids: readonly string[]
): void {
  if (ids.length === 0) {
    return
  }
  const byMailbox = cachesByDb.get(db)
  if (!byMailbox || byMailbox.size === 0) {
    return
  }
  for (const cache of byMailbox.values()) {
    for (const id of ids) {
      cache.conversation.delete(id)
      cache.orca.delete(id)
      cache.pendingRoutedIds.delete(id)
    }
  }
}

/** Insert an entry into an audience bucket while preserving ascending sequence order. */
export function insertAudienceCacheEntry(
  bucket: Map<string, CachedAudienceEntry>,
  entry: CachedAudienceEntry
): void {
  if (bucket.has(entry.id)) {
    return
  }
  let lastSequence = -1
  for (const existing of bucket.values()) {
    lastSequence = existing.sequence
  }
  if (bucket.size === 0 || entry.sequence >= lastSequence) {
    bucket.set(entry.id, entry)
    return
  }
  const sorted = [...bucket.values(), entry].toSorted((a, b) => a.sequence - b.sequence)
  bucket.clear()
  for (const item of sorted) {
    bucket.set(item.id, item)
  }
}

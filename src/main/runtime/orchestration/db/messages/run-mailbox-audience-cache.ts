import type { OrchestrationDb } from '../orchestration-db'
import type { MessageType } from '../orchestration-records'

export type CachedAudienceEntry = {
  id: string
  sequence: number
  type: MessageType
}

export type AudienceBucket = {
  entries: Map<string, CachedAudienceEntry>
  byType: Map<MessageType, Map<string, CachedAudienceEntry>>
  maxSequence: number
}

export type RunMailboxAudienceCache = {
  generationKey: string
  scannedThroughSequence: number
  typedScannedThrough: Map<MessageType, number>
  conversation: AudienceBucket
  orca: AudienceBucket
  pendingRoutedIds: Set<string>
}

// Cap cached mailboxes per database so long-lived processes never accumulate unbounded Run history.
const MAX_CACHED_MAILBOXES_PER_DB = 64

const cachesByDb = new WeakMap<OrchestrationDb, Map<string, RunMailboxAudienceCache>>()

function createEmptyBucket(): AudienceBucket {
  return { entries: new Map(), byType: new Map(), maxSequence: -1 }
}

function createEmptyCache(generationKey: string): RunMailboxAudienceCache {
  return {
    generationKey,
    scannedThroughSequence: -1,
    typedScannedThrough: new Map(),
    conversation: createEmptyBucket(),
    orca: createEmptyBucket(),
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
  cache.conversation = createEmptyBucket()
  cache.orca = createEmptyBucket()
  cache.pendingRoutedIds.clear()
}

export function deleteAudienceCacheEntry(bucket: AudienceBucket, id: string): void {
  const existing = bucket.entries.get(id)
  if (!existing) {
    return
  }
  bucket.entries.delete(id)
  const typed = bucket.byType.get(existing.type)
  if (typed) {
    typed.delete(id)
    if (typed.size === 0) {
      bucket.byType.delete(existing.type)
    }
  }
  if (bucket.entries.size === 0) {
    bucket.maxSequence = -1
  }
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
      deleteAudienceCacheEntry(cache.conversation, id)
      deleteAudienceCacheEntry(cache.orca, id)
      cache.pendingRoutedIds.delete(id)
    }
  }
}

function appendToBucket(bucket: AudienceBucket, entry: CachedAudienceEntry): void {
  bucket.entries.set(entry.id, entry)
  let typed = bucket.byType.get(entry.type)
  if (!typed) {
    typed = new Map()
    bucket.byType.set(entry.type, typed)
  }
  typed.set(entry.id, entry)
  if (entry.sequence > bucket.maxSequence) {
    bucket.maxSequence = entry.sequence
  }
}

/** Insert entries into an audience bucket in O(1) per ascending append; batch-sort only on out-of-order inserts. */
export function insertAudienceCacheEntries(
  bucket: AudienceBucket,
  incoming: readonly CachedAudienceEntry[]
): void {
  const unseen = incoming.filter((entry) => !bucket.entries.has(entry.id))
  if (unseen.length === 0) {
    return
  }
  let inOrder = true
  let prev = bucket.maxSequence
  for (const entry of unseen) {
    if (entry.sequence < prev) {
      inOrder = false
      break
    }
    prev = entry.sequence
  }
  if (inOrder) {
    for (const entry of unseen) {
      appendToBucket(bucket, entry)
    }
    return
  }
  const sorted = [...bucket.entries.values(), ...unseen].toSorted((a, b) => a.sequence - b.sequence)
  bucket.entries.clear()
  bucket.byType.clear()
  bucket.maxSequence = -1
  for (const item of sorted) {
    appendToBucket(bucket, item)
  }
}

export function* iterateTypedAudienceBucket(
  bucket: AudienceBucket,
  filterTypes: readonly MessageType[]
): Iterable<CachedAudienceEntry> {
  const unique = [...new Set(filterTypes)]
  if (unique.length === 1) {
    const typed = bucket.byType.get(unique[0]!)
    if (typed) {
      yield* typed.values()
    }
    return
  }
  const iterators = unique
    .map((type) => bucket.byType.get(type)?.values())
    .filter((iter): iter is MapIterator<CachedAudienceEntry> => iter !== undefined)
    .map((iter) => ({ iter, next: iter.next() }))
  for (;;) {
    let bestIndex = -1
    let bestSeq = Number.POSITIVE_INFINITY
    for (let i = 0; i < iterators.length; i++) {
      const state = iterators[i]!
      if (!state.next.done && state.next.value.sequence < bestSeq) {
        bestSeq = state.next.value.sequence
        bestIndex = i
      }
    }
    if (bestIndex === -1) {
      return
    }
    const chosen = iterators[bestIndex]!
    if (!chosen.next.done) {
      yield chosen.next.value
    }
    chosen.next = chosen.iter.next()
  }
}

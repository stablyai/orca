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
  dirtyOrder: boolean
}

export type RunMailboxAudienceCache = {
  generationKey: string
  scannedThroughSequence: number
  typedScannedThrough: Map<MessageType, number>
  hasTypedAhead: boolean
  conversation: AudienceBucket
  orca: AudienceBucket
  pendingRoutedIds: Set<string>
}

// High safety ceiling for active mailboxes with unread mail; drained mailboxes are evicted on mark-read.
const MAX_CACHED_MAILBOXES_PER_DB = 4096

const cachesByDb = new WeakMap<OrchestrationDb, Map<string, RunMailboxAudienceCache>>()

function createEmptyBucket(): AudienceBucket {
  return { entries: new Map(), byType: new Map(), maxSequence: -1, dirtyOrder: false }
}

function createEmptyCache(generationKey: string): RunMailboxAudienceCache {
  return {
    generationKey,
    scannedThroughSequence: -1,
    typedScannedThrough: new Map(),
    hasTypedAhead: false,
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
  cache.hasTypedAhead = false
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
    bucket.dirtyOrder = false
  }
}

/** Evict consumed message IDs after commit and drop drained mailbox entries so finished Runs retain nothing. */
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
  for (const [mailboxHandle, cache] of byMailbox) {
    for (const id of ids) {
      deleteAudienceCacheEntry(cache.conversation, id)
      deleteAudienceCacheEntry(cache.orca, id)
      cache.pendingRoutedIds.delete(id)
    }
    if (
      cache.conversation.entries.size === 0 &&
      cache.orca.entries.size === 0 &&
      cache.pendingRoutedIds.size === 0
    ) {
      byMailbox.delete(mailboxHandle)
    }
  }
}

/** Transaction-safe eviction: when called inside an open SQLite transaction, defer until after commit
 *  and evict only IDs confirmed `read = 1` so rolled-back reads never hide unread mail. */
export function schedulePruneReadMessagesFromAudienceCache(
  db: OrchestrationDb,
  ids: readonly string[]
): void {
  if (ids.length === 0 || !cachesByDb.get(db)?.size) {
    return
  }
  if (!db.db.isTransaction) {
    pruneReadMessagesFromAudienceCache(db, ids)
    return
  }
  const copy = [...ids]
  queueMicrotask(() => {
    if (!cachesByDb.get(db)?.size) {
      return
    }
    try {
      const confirmed: string[] = []
      for (let offset = 0; offset < copy.length; offset += 50) {
        const slice = copy.slice(offset, offset + 50)
        const rows = db.db
          .prepare(
            `SELECT id FROM messages WHERE id IN (${slice.map(() => '?').join(',')}) AND read = 1`
          )
          .all(...slice) as { id: string }[]
        for (const row of rows) {
          confirmed.push(row.id)
        }
      }
      pruneReadMessagesFromAudienceCache(db, confirmed)
    } catch {
      // Database closed before microtask ran; WeakMap already releases its cache.
    }
  })
}

function appendToBucket(bucket: AudienceBucket, entry: CachedAudienceEntry): void {
  if (entry.sequence < bucket.maxSequence) {
    bucket.dirtyOrder = true
  } else {
    bucket.maxSequence = entry.sequence
  }
  bucket.entries.set(entry.id, entry)
  let typed = bucket.byType.get(entry.type)
  if (!typed) {
    typed = new Map()
    bucket.byType.set(entry.type, typed)
  }
  typed.set(entry.id, entry)
}

/** Always O(1) per entry; out-of-order inserts defer sorting until the bucket is actually read. */
export function insertAudienceCacheEntries(
  bucket: AudienceBucket,
  incoming: readonly CachedAudienceEntry[]
): void {
  for (const entry of incoming) {
    if (!bucket.entries.has(entry.id)) {
      appendToBucket(bucket, entry)
    }
  }
}

/** Sort once before reading if out-of-order inserts occurred (e.g. after a typed peek or routed mail). */
export function ensureAudienceBucketOrdered(bucket: AudienceBucket): void {
  if (!bucket.dirtyOrder) {
    return
  }
  const sorted = [...bucket.entries.values()].toSorted((a, b) => a.sequence - b.sequence)
  bucket.entries.clear()
  bucket.byType.clear()
  bucket.maxSequence = -1
  bucket.dirtyOrder = false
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

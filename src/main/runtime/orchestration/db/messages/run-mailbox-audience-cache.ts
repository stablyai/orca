import { deferMailEffect } from '../committed-mail-effects'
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
  mailboxHandle: string
  generationKey: string
  scannedThroughSequence: number
  typedScannedThrough: Map<MessageType, number>
  hasTypedAhead: boolean
  conversation: AudienceBucket
  orca: AudienceBucket
  pendingRoutedIds: Set<string>
}

type DbAudienceCacheState = {
  byMailbox: Map<string, RunMailboxAudienceCache>
  ownersByMessageId: Map<string, Set<string>>
}

// High safety ceiling for active mailboxes with unread mail; drained mailboxes are evicted on mark-read.
const MAX_CACHED_MAILBOXES_PER_DB = 4096

const cachesByDb = new WeakMap<OrchestrationDb, DbAudienceCacheState>()

function createEmptyBucket(): AudienceBucket {
  return { entries: new Map(), byType: new Map(), maxSequence: -1, dirtyOrder: false }
}

function createEmptyCache(mailboxHandle: string, generationKey: string): RunMailboxAudienceCache {
  return {
    mailboxHandle,
    generationKey,
    scannedThroughSequence: -1,
    typedScannedThrough: new Map(),
    hasTypedAhead: false,
    conversation: createEmptyBucket(),
    orca: createEmptyBucket(),
    pendingRoutedIds: new Set()
  }
}

function getDbState(db: OrchestrationDb): DbAudienceCacheState {
  let state = cachesByDb.get(db)
  if (!state) {
    state = { byMailbox: new Map(), ownersByMessageId: new Map() }
    cachesByDb.set(db, state)
  }
  return state
}

function trackOwner(state: DbAudienceCacheState, mailboxHandle: string, id: string): void {
  let owners = state.ownersByMessageId.get(id)
  if (!owners) {
    owners = new Set()
    state.ownersByMessageId.set(id, owners)
  }
  owners.add(mailboxHandle)
}

function untrackOwner(state: DbAudienceCacheState, mailboxHandle: string, id: string): void {
  const owners = state.ownersByMessageId.get(id)
  if (!owners) {
    return
  }
  owners.delete(mailboxHandle)
  if (owners.size === 0) {
    state.ownersByMessageId.delete(id)
  }
}

function untrackAllForCache(state: DbAudienceCacheState, cache: RunMailboxAudienceCache): void {
  for (const id of cache.conversation.entries.keys()) {
    untrackOwner(state, cache.mailboxHandle, id)
  }
  for (const id of cache.orca.entries.keys()) {
    untrackOwner(state, cache.mailboxHandle, id)
  }
  for (const id of cache.pendingRoutedIds) {
    untrackOwner(state, cache.mailboxHandle, id)
  }
}

export function getRunMailboxAudienceCache(
  db: OrchestrationDb,
  mailboxHandle: string,
  generationKey: string
): RunMailboxAudienceCache {
  const state = getDbState(db)
  const { byMailbox } = state
  const existing = byMailbox.get(mailboxHandle)
  if (existing && existing.generationKey === generationKey) {
    byMailbox.delete(mailboxHandle)
    byMailbox.set(mailboxHandle, existing)
    return existing
  }
  if (existing) {
    untrackAllForCache(state, existing)
  }
  const fresh = createEmptyCache(mailboxHandle, generationKey)
  byMailbox.delete(mailboxHandle)
  byMailbox.set(mailboxHandle, fresh)
  if (byMailbox.size > MAX_CACHED_MAILBOXES_PER_DB) {
    const oldest = byMailbox.entries().next().value
    if (oldest) {
      untrackAllForCache(state, oldest[1])
      byMailbox.delete(oldest[0])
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
  const state = cachesByDb.get(db)
  const cache = state?.byMailbox.get(mailboxHandle)
  if (!state || !cache) {
    return
  }
  for (const id of ids) {
    cache.pendingRoutedIds.add(id)
    trackOwner(state, mailboxHandle, id)
  }
}

/** Reset a cached Run mailbox in-place when bulk routing moves unknown message IDs into it. */
export function resetRunMailboxAudienceCache(db: OrchestrationDb, mailboxHandle: string): void {
  const state = cachesByDb.get(db)
  const cache = state?.byMailbox.get(mailboxHandle)
  if (!state || !cache) {
    return
  }
  untrackAllForCache(state, cache)
  cache.scannedThroughSequence = -1
  cache.typedScannedThrough.clear()
  cache.hasTypedAhead = false
  cache.conversation = createEmptyBucket()
  cache.orca = createEmptyBucket()
  cache.pendingRoutedIds.clear()
}

export function deleteAudienceCacheEntry(
  db: OrchestrationDb,
  cache: RunMailboxAudienceCache,
  bucket: AudienceBucket,
  id: string
): void {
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
  const state = cachesByDb.get(db)
  if (
    state &&
    !cache.conversation.entries.has(id) &&
    !cache.orca.entries.has(id) &&
    !cache.pendingRoutedIds.has(id)
  ) {
    untrackOwner(state, cache.mailboxHandle, id)
  }
}

/** Evict consumed message IDs in O(k) via the reverse ID->mailbox index and drop drained mailboxes. */
export function pruneReadMessagesFromAudienceCache(
  db: OrchestrationDb,
  ids: readonly string[]
): void {
  if (ids.length === 0) {
    return
  }
  const state = cachesByDb.get(db)
  if (!state || state.ownersByMessageId.size === 0) {
    return
  }
  const touched = new Set<string>()
  for (const id of ids) {
    const owners = state.ownersByMessageId.get(id)
    if (!owners) {
      continue
    }
    for (const mailboxHandle of owners) {
      const cache = state.byMailbox.get(mailboxHandle)
      if (!cache) {
        untrackOwner(state, mailboxHandle, id)
        continue
      }
      cache.pendingRoutedIds.delete(id)
      deleteAudienceCacheEntry(db, cache, cache.conversation, id)
      deleteAudienceCacheEntry(db, cache, cache.orca, id)
      untrackOwner(state, mailboxHandle, id)
      touched.add(mailboxHandle)
    }
  }
  for (const mailboxHandle of touched) {
    const cache = state.byMailbox.get(mailboxHandle)
    if (
      cache &&
      cache.conversation.entries.size === 0 &&
      cache.orca.entries.size === 0 &&
      cache.pendingRoutedIds.size === 0
    ) {
      state.byMailbox.delete(mailboxHandle)
    }
  }
}

/** Transaction-safe eviction: when called inside an open SQLite transaction, defer until after commit
 *  and evict only IDs confirmed `read = 1` so rolled-back reads never hide unread mail. */
export function schedulePruneReadMessagesFromAudienceCache(
  db: OrchestrationDb,
  ids: readonly string[]
): void {
  if (ids.length === 0 || !cachesByDb.get(db)?.ownersByMessageId.size) {
    return
  }
  if (!db.db.isTransaction) {
    pruneReadMessagesFromAudienceCache(db, ids)
    return
  }
  if (deferMailEffect(() => pruneReadMessagesFromAudienceCache(db, ids))) {
    return
  }
  const copy = [...ids]
  queueMicrotask(() => {
    if (!cachesByDb.get(db)?.ownersByMessageId.size) {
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
          .all(...slice)
        for (const row of rows) {
          if (typeof row?.id === 'string') {
            confirmed.push(row.id)
          }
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
  db: OrchestrationDb,
  cache: RunMailboxAudienceCache,
  bucket: AudienceBucket,
  incoming: readonly CachedAudienceEntry[]
): void {
  const state = cachesByDb.get(db)
  for (const entry of incoming) {
    if (!bucket.entries.has(entry.id)) {
      appendToBucket(bucket, entry)
      if (state) {
        trackOwner(state, cache.mailboxHandle, entry.id)
      }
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

import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type {
  MessagePriority,
  MessageRow,
  MessageType
} from '../../../../orchestration/db/orchestration-records'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from '../../../../orchestration/db/messages/mailbox-routing-page'
import {
  filterUnreadMailboxMessageIds,
  iterateTypedAudienceBucket,
  loadMailboxMessagesByIds,
  type AudienceDeliverySelection
} from '../../../../orchestration/db/messages/role-mailbox-filtered-selection'
import {
  ensureAudienceBucketOrdered,
  type CachedAudienceEntry
} from '../../../../orchestration/db/messages/audience-bucket'
import {
  deleteAudienceCacheEntry,
  getRunMailboxAudienceCache,
  settleRoutedAudienceIds,
  type RunMailboxAudienceCache
} from '../../../../orchestration/db/messages/run-mailbox-audience-cache'
import {
  MAIL_PRIORITY_RANK,
  MAIL_PRIORITY_RANK_SQL
} from '../../../../orchestration/db/messages/message-priority-order'
import type { StructuredMailProvenanceCache } from '../../../../orchestration/mailbox/structured-mail/structured-mail-source'
import {
  AUDIENCE_META_COLUMNS,
  cacheAudienceRows,
  classifyAudienceBatch,
  resolveCheckMailAudience,
  type AudienceMetaRow,
  type CheckMailAudience
} from './check-audience-classifier'

export { resolveCheckMailAudience, type CheckMailAudience }

export type RunMailboxAudienceReader = {
  audience: CheckMailAudience
  filterMessages: (messages: readonly MessageRow[]) => MessageRow[]
  selectDeliveryIds: (limit: number, wakeTypes?: MessageType[]) => AudienceDeliverySelection
  readPeek: (limit: number, typeFilter?: MessageType[]) => MessageRow[]
}

/** Per-invocation reader backed by a bounded DB-scoped high-water sequence cache so repeated checks
 *  and typed peeks never rescan excluded opposite-audience history, and routed older mail stays visible. */
export function resolveRunMailboxAudienceReader(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  runId: string
  consumerGeneration: number
  sessionId: string | undefined
}): RunMailboxAudienceReader | undefined {
  const audience = resolveCheckMailAudience(args.runtime, args.sessionId)
  if (!audience || !args.sessionId) {
    return undefined
  }
  const sessionId = args.sessionId
  const mailboxHandle = `run:${args.runId}`
  const generationKey = `${sessionId}:${args.consumerGeneration}`
  const provenanceCache: StructuredMailProvenanceCache = new Map()
  const senderSnapshot = args.runtime.parts.mail.orchestrationSenderNames.snapshotReader()
  const wantConversation = audience === 'conversation'
  const getCache = (): RunMailboxAudienceCache =>
    getRunMailboxAudienceCache(args.db, mailboxHandle, generationKey)

  const recordRows = (cache: RunMailboxAudienceCache, rows: readonly AudienceMetaRow[]): void =>
    cacheAudienceRows(
      { db: args.db, mailboxHandle, sessionId, senderSnapshot, provenanceCache },
      cache,
      rows
    )

  const scannedThroughForType = (cache: RunMailboxAudienceCache, type: MessageType): number =>
    Math.max(cache.scannedThroughSequence, cache.typedScannedThrough.get(type) ?? -1)

  const queueKey = (priority: MessagePriority, type?: MessageType): string =>
    type ? `${priority}:${type}` : priority

  const scannedThroughInQueue = (
    cache: RunMailboxAudienceCache,
    priority: MessagePriority,
    type?: MessageType
  ): number =>
    Math.max(
      type ? scannedThroughForType(cache, type) : cache.scannedThroughSequence,
      cache.queueScannedThrough.get(priority) ?? -1,
      cache.queueScannedThrough.get(queueKey(priority, type)) ?? -1
    )

  const drainPendingRouted = (cache: RunMailboxAudienceCache): void => {
    if (cache.pendingRoutedIds.size === 0) {
      return
    }
    const pendingIds = [...cache.pendingRoutedIds]
    for (let offset = 0; offset < pendingIds.length; offset += ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
      const slice = pendingIds.slice(offset, offset + ORCHESTRATION_DELIVERY_BATCH_LIMIT)
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: AUDIENCE_META_COLUMNS lists every column of AudienceMetaRow.
      const rows = args.db.db
        .prepare(
          `SELECT ${AUDIENCE_META_COLUMNS} FROM messages INDEXED BY idx_messages_id
           WHERE run_id = ? AND to_handle = ? AND read = 0
             AND delivery_contract = 'current_delivery'
             AND id IN (${slice.map(() => '?').join(',')})`
        )
        .all(args.runId, mailboxHandle, ...slice) as AudienceMetaRow[]
      // Rows past the scan position wait for the scan; caching them early would jump older unscanned mail.
      recordRows(
        cache,
        rows.filter((row) => row.sequence <= scannedThroughInQueue(cache, row.priority, row.type))
      )
      settleRoutedAudienceIds(args.db, cache, slice)
    }
  }

  /** Reads mail in queue order, a page at a time, until more than `limit` of this audience's is
   *  cached with nothing unread ahead of it. Returns whether all of it was read. */
  const scanQueue = (
    cache: RunMailboxAudienceCache,
    limit: number,
    priorities: readonly MessagePriority[],
    type?: MessageType
  ): boolean => {
    const stmt = args.db.db.prepare(
      `SELECT ${AUDIENCE_META_COLUMNS} FROM messages INDEXED BY ${type ? 'idx_messages_unread_typed_priority' : 'idx_messages_unread_priority'}
       WHERE run_id = ? AND to_handle = ? AND read = 0
         AND delivery_contract = 'current_delivery'
         AND ${MAIL_PRIORITY_RANK_SQL} = ? AND sequence > ?
         ${type ? "AND type = ? AND priority IN ('urgent', 'high')" : ''}
       ORDER BY sequence ASC LIMIT ?`
    )
    const { entries } = cache[audience]
    let covered = 0
    for (const priority of priorities) {
      let cursor = scannedThroughInQueue(cache, priority, type)
      // Counted once, then per page: recounting the bucket for every page is quadratic.
      for (const entry of entries.values()) {
        if (
          entry.priority === priority &&
          entry.sequence <= cursor &&
          (!type || entry.type === type)
        ) {
          covered++
        }
      }
      for (let morePages = true; morePages;) {
        if (covered > limit) {
          return false
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: AUDIENCE_META_COLUMNS lists every column of AudienceMetaRow.
        const page = stmt.all(
          args.runId,
          mailboxHandle,
          MAIL_PRIORITY_RANK[priority],
          cursor,
          ...(type ? [type] : []),
          ORCHESTRATION_DELIVERY_BATCH_LIMIT
        ) as AudienceMetaRow[]
        recordRows(cache, page)
        covered += page.filter((row) => entries.has(row.id)).length
        cursor = page.at(-1)?.sequence ?? cursor
        cache.queueScannedThrough.set(queueKey(priority, type), cursor)
        morePages = page.length >= ORCHESTRATION_DELIVERY_BATCH_LIMIT
      }
    }
    return covered <= limit
  }

  const scanTypedCursors = (
    cache: RunMailboxAudienceCache,
    types: readonly MessageType[],
    targetCount: number,
    stopOnAny: boolean
  ): void => {
    const stmt = args.db.db.prepare(
      `SELECT ${AUDIENCE_META_COLUMNS} FROM messages INDEXED BY idx_messages_unread_current_run_type
       WHERE run_id = ? AND to_handle = ? AND read = 0
         AND delivery_contract = 'current_delivery'
         AND type = ?
         AND sequence > ?
       ORDER BY sequence ASC LIMIT ?`
    )
    const unique = [...new Set(types)]
    const anyMatched = () =>
      unique.reduce((sum, t) => sum + (cache[audience].byType.get(t)?.size ?? 0), 0)
    for (const type of unique) {
      if (stopOnAny && anyMatched() >= targetCount) {
        break
      }
      const typeEnough = () =>
        stopOnAny
          ? anyMatched() >= targetCount
          : (cache[audience].byType.get(type)?.size ?? 0) >= targetCount
      let cursor = scannedThroughForType(cache, type)
      while (!typeEnough()) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: AUDIENCE_META_COLUMNS lists every column of AudienceMetaRow.
        const page = stmt.all(
          args.runId,
          mailboxHandle,
          type,
          cursor,
          ORCHESTRATION_DELIVERY_BATCH_LIMIT
        ) as AudienceMetaRow[]
        if (page.length === 0) {
          break
        }
        recordRows(cache, page)
        cursor = page.at(-1)!.sequence
        cache.typedScannedThrough.set(type, cursor)
        if (page.length < ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
          break
        }
      }
    }
  }

  const collectFromBucket = (
    cache: RunMailboxAudienceCache,
    limit: number,
    filterTypes?: readonly MessageType[]
  ): AudienceDeliverySelection => {
    const bucket = cache[audience]
    ensureAudienceBucketOrdered(bucket)
    const selected: CachedAudienceEntry[] = []
    let hasMore = false
    const pending: CachedAudienceEntry[] = []
    const flush = (): boolean => {
      if (pending.length === 0) {
        return false
      }
      const batch = pending.splice(0)
      const unread = filterUnreadMailboxMessageIds(
        args.db,
        batch.map((entry) => entry.id),
        mailboxHandle
      )
      for (const entry of batch) {
        if (!unread.has(entry.id)) {
          deleteAudienceCacheEntry(args.db, cache, bucket, entry.id)
          continue
        }
        if (selected.length < limit) {
          selected.push(entry)
        } else {
          hasMore = true
        }
      }
      return hasMore
    }
    const source = filterTypes?.length
      ? iterateTypedAudienceBucket(bucket, filterTypes)
      : bucket.entries.values()
    for (const entry of source) {
      pending.push(entry)
      if (pending.length >= ORCHESTRATION_DELIVERY_BATCH_LIMIT && flush()) {
        break
      }
    }
    if (!hasMore) {
      flush()
    }
    // Priority picks the batch; within it, a later message supersedes an earlier one.
    const oldestFirst = selected.toSorted((a, b) => a.sequence - b.sequence)
    return { messageIds: oldestFirst.map(({ id }) => id), hasMore }
  }

  const selectDeliveryIds = (
    limit: number,
    wakeTypes?: MessageType[]
  ): AudienceDeliverySelection => {
    const cache = getCache()
    drainPendingRouted(cache)
    if (wakeTypes?.length) {
      // Probe requested wake types via the type index, stopping as soon as one matching message is found.
      scanTypedCursors(cache, wakeTypes, 1, true)
      if (collectFromBucket(cache, 1, wakeTypes).messageIds.length === 0) {
        return { messageIds: [], hasMore: false }
      }
    }
    for (;;) {
      const allRead = scanQueue(cache, limit, ['urgent', 'high', 'normal'])
      if (allRead) {
        cache.scannedThroughSequence = Math.max(...cache.queueScannedThrough.values())
        cache.queueScannedThrough.clear()
        cache.typedScannedThrough.clear()
      }
      const result = collectFromBucket(cache, limit)
      if (result.hasMore || allRead) {
        return result
      }
    }
  }

  const readPeek = (limit: number, typeFilter?: MessageType[]): MessageRow[] => {
    if (!typeFilter?.length) {
      return loadMailboxMessagesByIds(args.db, selectDeliveryIds(limit).messageIds)
    }
    const cache = getCache()
    drainPendingRouted(cache)
    for (const type of new Set(typeFilter)) {
      scanQueue(cache, limit, ['urgent', 'high'], type)
    }
    scanTypedCursors(cache, typeFilter, limit, false)
    return loadMailboxMessagesByIds(args.db, collectFromBucket(cache, limit, typeFilter).messageIds)
  }

  const filterMessages = (messages: readonly MessageRow[]): MessageRow[] => {
    const classified = classifyAudienceBatch({
      db: args.db,
      mailboxHandle,
      sessionId,
      senderSnapshot,
      provenanceCache,
      messages
    })
    return messages.filter((message) => classified.get(message.id) === wantConversation)
  }

  return { audience, filterMessages, selectDeliveryIds, readPeek }
}

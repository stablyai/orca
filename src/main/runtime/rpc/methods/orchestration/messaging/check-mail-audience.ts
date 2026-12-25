import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { MessageRow, MessageType } from '../../../../orchestration/db/orchestration-records'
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
  insertAudienceCacheEntries,
  settleRoutedAudienceIds,
  type RunMailboxAudienceCache
} from '../../../../orchestration/db/messages/run-mailbox-audience-cache'
import type { StructuredMailProvenanceCache } from '../../../../orchestration/mailbox/structured-mail/structured-mail-source'
import {
  AUDIENCE_META_COLUMNS,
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
  const senderSnapshot = args.runtime.orchestrationSenderNames.snapshotReader()
  const wantConversation = audience === 'conversation'
  const getCache = (): RunMailboxAudienceCache =>
    getRunMailboxAudienceCache(args.db, mailboxHandle, generationKey)

  const recordRows = (cache: RunMailboxAudienceCache, rows: readonly AudienceMetaRow[]): void => {
    const unseen = rows.filter(
      (row) => !cache.conversation.entries.has(row.id) && !cache.orca.entries.has(row.id)
    )
    if (unseen.length === 0) {
      return
    }
    const classified = classifyAudienceBatch({
      db: args.db,
      mailboxHandle,
      sessionId,
      senderSnapshot,
      provenanceCache,
      messages: unseen
    })
    const convEntries: CachedAudienceEntry[] = []
    const orcaEntries: CachedAudienceEntry[] = []
    for (const row of unseen) {
      const entry: CachedAudienceEntry = { id: row.id, sequence: row.sequence, type: row.type }
      ;(classified.get(row.id) ? convEntries : orcaEntries).push(entry)
    }
    insertAudienceCacheEntries(args.db, cache, cache.conversation, convEntries)
    insertAudienceCacheEntries(args.db, cache, cache.orca, orcaEntries)
  }

  const scannedThroughForType = (cache: RunMailboxAudienceCache, type: MessageType): number =>
    Math.max(cache.scannedThroughSequence, cache.typedScannedThrough.get(type) ?? -1)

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
        rows.filter((row) => row.sequence <= scannedThroughForType(cache, row.type))
      )
      settleRoutedAudienceIds(args.db, cache, slice)
    }
  }

  const scanNextPage = (cache: RunMailboxAudienceCache): AudienceMetaRow[] => {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: AUDIENCE_META_COLUMNS lists every column of AudienceMetaRow.
    const page = args.db.db
      .prepare(
        `SELECT ${AUDIENCE_META_COLUMNS} FROM messages
         WHERE run_id = ? AND to_handle = ? AND read = 0
           AND delivery_contract = 'current_delivery'
           AND sequence > ?
         ORDER BY sequence ASC LIMIT ?`
      )
      .all(
        args.runId,
        mailboxHandle,
        cache.scannedThroughSequence,
        ORCHESTRATION_DELIVERY_BATCH_LIMIT
      ) as AudienceMetaRow[]
    if (page.length > 0) {
      recordRows(cache, page)
      cache.scannedThroughSequence = page.at(-1)!.sequence
    }
    return page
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
        if (cursor > cache.scannedThroughSequence) {
          cache.hasTypedAhead = true
        }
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
    const selected: string[] = []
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
          selected.push(entry.id)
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
    return { messageIds: selected, hasMore }
  }

  const coveredCount = (cache: RunMailboxAudienceCache, maxNeeded: number): number => {
    const bucket = cache[audience]
    if (!cache.hasTypedAhead) {
      return bucket.entries.size
    }
    let count = 0
    for (const entry of bucket.entries.values()) {
      if (entry.sequence <= cache.scannedThroughSequence) {
        count++
        if (count >= maxNeeded) {
          return count
        }
      }
    }
    return count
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
    let morePages = true
    for (;;) {
      // Counted once, then per page: recounting the bucket for every page is quadratic.
      let covered = coveredCount(cache, limit + 1)
      while (morePages && covered <= limit) {
        const page = scanNextPage(cache)
        covered += page.filter((row) => cache[audience].entries.has(row.id)).length
        morePages = page.length >= ORCHESTRATION_DELIVERY_BATCH_LIMIT
      }
      if (!morePages) {
        cache.hasTypedAhead = false
        cache.typedScannedThrough.clear()
      }
      const result = collectFromBucket(cache, limit)
      if (result.hasMore || !morePages) {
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

import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { MessageRow, MessageType } from '../../../../orchestration/db/orchestration-records'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from '../../../../orchestration/db/messages/mailbox-routing-page'
import {
  filterUnreadMailboxMessageIds,
  iterateTypedAudienceBucket,
  loadMailboxMessagesByIds
} from '../../../../orchestration/db/messages/role-mailbox-filtered-selection'
import {
  ensureAudienceBucketOrdered,
  type CachedAudienceEntry
} from '../../../../orchestration/db/messages/audience-bucket'
import {
  deleteAudienceCacheEntry,
  getRunMailboxAudienceCache,
  insertAudienceCacheEntries
} from '../../../../orchestration/db/messages/run-mailbox-audience-cache'
import { runOwnsDirectMessageSql } from '../../../../orchestration/db/runs/run-coordinator-mail-routing'
import type { StructuredMailProvenanceCache } from '../../../../orchestration/mailbox/structured-mail/structured-mail-source'
import {
  AUDIENCE_META_COLUMNS,
  classifyAudienceBatch,
  type AudienceMetaRow,
  type CheckMailAudience
} from './check-audience-classifier'

/** Read unread direct mail for a bound chat using cached lightweight metadata so excluded messages
 *  never have their bodies copied, unrelated types are filtered in SQL before classification, and
 *  unchanged repeated checks never rescan. */
export function readAudienceFilteredDirectMessages(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  handle: string
  sessionId: string
  audience: CheckMailAudience
  typeFilter?: MessageType[]
  runId?: string
  excludeRunIds?: readonly string[]
}): MessageRow[] {
  const cacheKey = `${args.sessionId}:${args.runId ?? ''}:${args.excludeRunIds?.join(',') ?? ''}`
  const cache = getRunMailboxAudienceCache(args.db, `direct:${args.handle}`, cacheKey)
  const provenanceCache: StructuredMailProvenanceCache = new Map()
  const senderSnapshot = args.runtime.orchestrationSenderNames.snapshotReader()

  const extraClauses: string[] = []
  const extraParams: (string | number)[] = []
  if (args.runId !== undefined) {
    extraClauses.push('run_id = ?')
    extraParams.push(args.runId)
  }
  if (args.excludeRunIds?.length) {
    extraClauses.push(`run_id NOT IN (${args.excludeRunIds.map(() => '?').join(',')})`)
    extraParams.push(...args.excludeRunIds)
  }
  const extraSql = extraClauses.length ? ` AND ${extraClauses.join(' AND ')}` : ''

  const recordPage = (page: readonly AudienceMetaRow[]): void => {
    const unseen = page.filter(
      (row) => !cache.conversation.entries.has(row.id) && !cache.orca.entries.has(row.id)
    )
    if (unseen.length === 0) {
      return
    }
    const classified = classifyAudienceBatch({
      db: args.db,
      mailboxHandle: args.handle,
      sessionId: args.sessionId,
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

  if (args.typeFilter?.length) {
    const stmt = args.db.db.prepare(
      `SELECT ${AUDIENCE_META_COLUMNS} FROM messages
       WHERE to_handle = ? AND read = 0
         AND delivery_contract = 'current_delivery'
         AND type = ?${extraSql}
         AND sequence > ?
       ORDER BY sequence ASC LIMIT ?`
    )
    for (const type of new Set(args.typeFilter)) {
      let cursor = Math.max(cache.scannedThroughSequence, cache.typedScannedThrough.get(type) ?? -1)
      for (;;) {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: AUDIENCE_META_COLUMNS lists every column of AudienceMetaRow.
        const page = stmt.all(
          args.handle,
          type,
          ...extraParams,
          cursor,
          ORCHESTRATION_DELIVERY_BATCH_LIMIT
        ) as AudienceMetaRow[]
        if (page.length === 0) {
          break
        }
        recordPage(page)
        cursor = page.at(-1)!.sequence
        cache.typedScannedThrough.set(type, cursor)
        if (page.length < ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
          break
        }
      }
    }
  } else {
    const stmt = args.db.db.prepare(
      `SELECT ${AUDIENCE_META_COLUMNS} FROM messages
       WHERE to_handle = ? AND read = 0
         AND delivery_contract = 'current_delivery'${extraSql}
         AND sequence > ?
       ORDER BY sequence ASC LIMIT ?`
    )
    let cursor = cache.scannedThroughSequence
    for (;;) {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: AUDIENCE_META_COLUMNS lists every column of AudienceMetaRow.
      const page = stmt.all(
        args.handle,
        ...extraParams,
        cursor,
        ORCHESTRATION_DELIVERY_BATCH_LIMIT
      ) as AudienceMetaRow[]
      if (page.length === 0) {
        break
      }
      recordPage(page)
      cursor = page.at(-1)!.sequence
      cache.scannedThroughSequence = cursor
      if (page.length < ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
        break
      }
    }
  }

  const bucket = cache[args.audience]
  ensureAudienceBucketOrdered(bucket)
  const matchingIds: string[] = []
  const pending: CachedAudienceEntry[] = []
  const flush = (): void => {
    if (pending.length === 0) {
      return
    }
    const batch = pending.splice(0)
    const batchIds = batch.map((entry) => entry.id)
    const unread = filterUnreadMailboxMessageIds(args.db, batchIds, args.handle)
    const liveIds: string[] = []
    for (const entry of batch) {
      if (!unread.has(entry.id)) {
        deleteAudienceCacheEntry(args.db, cache, bucket, entry.id)
      } else {
        liveIds.push(entry.id)
      }
    }
    if (liveIds.length === 0) {
      return
    }
    const eligibleRows = args.db.db
      .prepare(
        `SELECT id FROM messages INDEXED BY idx_messages_id WHERE id IN (${liveIds.map(() => '?').join(',')})
           AND NOT ${runOwnsDirectMessageSql('messages')}`
      )
      .all(...liveIds)
    const eligible = new Set(
      eligibleRows.flatMap((row) => (typeof row?.id === 'string' ? [row.id] : []))
    )
    for (const id of liveIds) {
      if (eligible.has(id)) {
        matchingIds.push(id)
      }
    }
  }
  const source = args.typeFilter?.length
    ? iterateTypedAudienceBucket(bucket, args.typeFilter)
    : bucket.entries.values()
  for (const entry of source) {
    pending.push(entry)
    if (pending.length >= ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
      flush()
    }
  }
  flush()
  return loadMailboxMessagesByIds(args.db, matchingIds)
}

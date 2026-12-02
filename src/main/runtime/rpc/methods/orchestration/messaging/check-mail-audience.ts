import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { MessageRow, MessageType } from '../../../../orchestration/db/orchestration-records'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from '../../../../orchestration/db/messages/mailbox-routing-page'
import {
  filterUnreadMailboxMessageIds,
  loadMailboxMessagesByIds,
  type AudienceDeliverySelection
} from '../../../../orchestration/db/messages/role-mailbox-filtered-selection'
import {
  deleteAudienceCacheEntry,
  ensureAudienceBucketOrdered,
  getRunMailboxAudienceCache,
  insertAudienceCacheEntries,
  iterateTypedAudienceBucket,
  type CachedAudienceEntry,
  type RunMailboxAudienceCache
} from '../../../../orchestration/db/messages/run-mailbox-audience-cache'
import {
  structuredMailBatchSource,
  type MailSourceMessage,
  type StructuredMailProvenanceCache
} from '../../../../orchestration/mailbox/structured-mail/structured-mail-source'
import { runtimeChatHost } from '../../../../../external-conversations/external-conversation-chat'
import { isConversationReport } from '../../../../../external-conversations/external-conversation-turn-opener'
import { conversationMailReadAudience } from '../../../../../external-conversations/external-conversation-turn-state'

export type CheckMailAudience = 'conversation' | 'orca'

export type AudienceMetaRow = MailSourceMessage & { sequence: number }

// Lightweight metadata columns only: never copy `body` or `subject` while classifying audience.
export const AUDIENCE_META_COLUMNS =
  'id, sequence, from_handle, run_id, type, payload, answer_sender_snapshot, created_at, thread_id'

/** Audience scope for unread mail checks from a chat bound to an external conversation; null when
 *  no audience split applies (unbound chats, terminal agents, or a bot's shared Chat in an Orca turn). */
export function resolveCheckMailAudience(
  runtime: OrcaRuntimeService,
  sessionId: string | undefined
): CheckMailAudience | null {
  if (!sessionId) {
    return null
  }
  const seam = runtime.getExternalConversationSeam()
  if (!seam) {
    return null
  }
  const chats = runtimeChatHost(runtime)
  return conversationMailReadAudience(
    seam.linkForSession(sessionId),
    seam.conversationTurn(chats, sessionId),
    chats.current()?.publishedWork(sessionId)?.activeTurnOpener ?? null
  )
}

export function classifyAudienceBatch(args: {
  db: OrchestrationDb
  mailboxHandle: string
  sessionId: string
  senderSnapshot: ReturnType<OrcaRuntimeService['orchestrationSenderNames']['snapshotReader']>
  provenanceCache: StructuredMailProvenanceCache
  messages: readonly MailSourceMessage[]
}): Map<string, boolean> {
  const result = new Map<string, boolean>()
  if (args.messages.length === 0) {
    return result
  }
  const batchSource = structuredMailBatchSource({
    db: args.db,
    mailboxHandle: args.mailboxHandle,
    dispatchId: null,
    batch: args.messages,
    senderSnapshot: args.senderSnapshot,
    sessionId: args.sessionId,
    provenanceCache: args.provenanceCache
  })
  const sources = batchSource.memberSources()
  for (const message of args.messages) {
    const from = sources.get(message.id)
    result.set(
      message.id,
      from ? isConversationReport({ kind: 'message', role: 'user', blocks: [], from }) : false
    )
  }
  return result
}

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
    insertAudienceCacheEntries(cache.conversation, convEntries)
    insertAudienceCacheEntries(cache.orca, orcaEntries)
  }

  const drainPendingRouted = (cache: RunMailboxAudienceCache): void => {
    if (cache.pendingRoutedIds.size === 0) {
      return
    }
    const pendingIds = [...cache.pendingRoutedIds]
    cache.pendingRoutedIds.clear()
    for (let offset = 0; offset < pendingIds.length; offset += ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
      const slice = pendingIds.slice(offset, offset + ORCHESTRATION_DELIVERY_BATCH_LIMIT)
      const rows = args.db.db
        .prepare(
          `SELECT ${AUDIENCE_META_COLUMNS} FROM messages INDEXED BY idx_messages_id
           WHERE run_id = ? AND to_handle = ? AND read = 0
             AND delivery_contract = 'current_delivery'
             AND id IN (${slice.map(() => '?').join(',')})`
        )
        .all(args.runId, mailboxHandle, ...slice) as AudienceMetaRow[]
      recordRows(cache, rows)
    }
  }

  const scanNextPage = (cache: RunMailboxAudienceCache): boolean => {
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
    if (page.length === 0) {
      return false
    }
    cache.scannedThroughSequence = page.at(-1)!.sequence
    recordRows(cache, page)
    return page.length >= ORCHESTRATION_DELIVERY_BATCH_LIMIT
  }

  const scanTypedCursors = (
    cache: RunMailboxAudienceCache,
    types: readonly MessageType[]
  ): void => {
    const stmt = args.db.db.prepare(
      `SELECT ${AUDIENCE_META_COLUMNS} FROM messages INDEXED BY idx_messages_unread_current_run_type
       WHERE run_id = ? AND to_handle = ? AND read = 0
         AND delivery_contract = 'current_delivery'
         AND type = ?
         AND sequence > ?
       ORDER BY sequence ASC LIMIT ?`
    )
    for (const type of new Set(types)) {
      let cursor = Math.max(cache.scannedThroughSequence, cache.typedScannedThrough.get(type) ?? -1)
      for (;;) {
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
        cursor = page.at(-1)!.sequence
        cache.typedScannedThrough.set(type, cursor)
        recordRows(cache, page)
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
        batch.map((entry) => entry.id)
      )
      for (const entry of batch) {
        if (!unread.has(entry.id)) {
          deleteAudienceCacheEntry(bucket, entry.id)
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

  const selectDeliveryIds = (
    limit: number,
    wakeTypes?: MessageType[]
  ): AudienceDeliverySelection => {
    const cache = getCache()
    drainPendingRouted(cache)
    if (wakeTypes?.length) {
      // Probe requested wake types via the type index before touching unrelated cached types.
      scanTypedCursors(cache, wakeTypes)
      if (collectFromBucket(cache, 1, wakeTypes).messageIds.length === 0) {
        return { messageIds: [], hasMore: false }
      }
    }
    let morePages = true
    for (;;) {
      while (morePages && cache[audience].entries.size <= limit) {
        morePages = scanNextPage(cache)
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
    scanTypedCursors(cache, typeFilter)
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

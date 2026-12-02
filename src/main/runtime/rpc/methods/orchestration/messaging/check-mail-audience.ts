import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import type { MessageRow, MessageType } from '../../../../orchestration/db/orchestration-records'
import { exposeMessageListTimestamps } from '../../../../orchestration/db/utc-timestamp'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from '../../../../orchestration/db/messages/mailbox-routing-page'
import type { AudienceDeliverySelection } from '../../../../orchestration/db/messages/role-mailbox-filtered-selection'
import {
  structuredMailBatchSource,
  type MailSourceMessage,
  type StructuredMailProvenanceCache
} from '../../../../orchestration/mailbox/structured-mail/structured-mail-source'
import { runtimeChatHost } from '../../../../../external-conversations/external-conversation-chat'
import { isConversationReport } from '../../../../../external-conversations/external-conversation-turn-opener'
import { conversationMailReadAudience } from '../../../../../external-conversations/external-conversation-turn-state'

export type CheckMailAudience = 'conversation' | 'orca'

type AudienceMetaRow = MailSourceMessage & { sequence: number }
type CachedAudienceEntry = { id: string; sequence: number; type: MessageType }

type MailboxAudienceScanCache = {
  generationKey: string
  scannedThroughSequence: number
  conversation: Map<string, CachedAudienceEntry>
  orca: Map<string, CachedAudienceEntry>
  classified: Map<string, boolean>
}

// Lightweight metadata columns only: never copy `body` or `subject` while classifying audience.
const AUDIENCE_META_COLUMNS =
  'id, sequence, from_handle, run_id, type, payload, answer_sender_snapshot, created_at, thread_id'

const mailboxCaches = new WeakMap<OrchestrationDb, Map<string, MailboxAudienceScanCache>>()

function getMailboxCache(
  db: OrchestrationDb,
  mailboxHandle: string,
  sessionId: string,
  consumerGeneration: number
): MailboxAudienceScanCache {
  let byMailbox = mailboxCaches.get(db)
  if (!byMailbox) {
    byMailbox = new Map()
    mailboxCaches.set(db, byMailbox)
  }
  const generationKey = `${sessionId}:${consumerGeneration}`
  const existing = byMailbox.get(mailboxHandle)
  if (existing && existing.generationKey === generationKey) {
    return existing
  }
  const fresh: MailboxAudienceScanCache = {
    generationKey,
    scannedThroughSequence: -1,
    conversation: new Map(),
    orca: new Map(),
    classified: new Map()
  }
  byMailbox.set(mailboxHandle, fresh)
  return fresh
}

/** Reset the high-water sequence cursor after direct mail with older sequences is routed into a Run. */
export function invalidateRunMailboxAudienceCache(db: OrchestrationDb, runId: string): void {
  mailboxCaches.get(db)?.delete(`run:${runId}`)
}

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

function classifyBatch(args: {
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

/** Reuse structured mail provenance classification so `check` only exposes messages whose audience
 *  matches the calling turn, keeping cross-audience siblings unread for their own turns. */
export function createCheckMailAudienceFilter(args: {
  runtime: OrcaRuntimeService
  db: OrchestrationDb
  mailboxHandle: string
  sessionId: string
  audience: CheckMailAudience
}): (messages: readonly MessageRow[]) => MessageRow[] {
  const provenanceCache: StructuredMailProvenanceCache = new Map()
  const senderSnapshot = args.runtime.orchestrationSenderNames.snapshotReader()
  const wantConversation = args.audience === 'conversation'
  return (messages) => {
    const classified = classifyBatch({ ...args, senderSnapshot, provenanceCache, messages })
    return messages.filter((message) => classified.get(message.id) === wantConversation)
  }
}

export type RunMailboxAudienceReader = {
  audience: CheckMailAudience
  filterMessages: (messages: readonly MessageRow[]) => MessageRow[]
  selectDeliveryIds: (limit: number, wakeTypes?: MessageType[]) => AudienceDeliverySelection
  readPeek: (limit: number, typeFilter?: MessageType[]) => MessageRow[]
}

/** Per-invocation reader backed by a DB-scoped high-water sequence cache so repeated checks never
 *  rescan or reclassify excluded opposite-audience history, and typed peeks preserve the type index. */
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
  const provenanceCache: StructuredMailProvenanceCache = new Map()
  const senderSnapshot = args.runtime.orchestrationSenderNames.snapshotReader()
  const wantConversation = audience === 'conversation'
  const cache = getMailboxCache(args.db, mailboxHandle, sessionId, args.consumerGeneration)

  const classifyUncached = (rows: readonly MailSourceMessage[]): void => {
    const missing = rows.filter((row) => !cache.classified.has(row.id))
    if (missing.length === 0) {
      return
    }
    for (const [id, isConv] of classifyBatch({
      db: args.db,
      mailboxHandle,
      sessionId,
      senderSnapshot,
      provenanceCache,
      messages: missing
    })) {
      cache.classified.set(id, isConv)
    }
  }

  const advance = (): void => {
    const pageStmt = args.db.db.prepare(
      `SELECT ${AUDIENCE_META_COLUMNS} FROM messages
       WHERE run_id = ? AND to_handle = ? AND read = 0
         AND delivery_contract = 'current_delivery'
         AND sequence > ?
       ORDER BY sequence ASC LIMIT ?`
    )
    for (;;) {
      const page = pageStmt.all(
        args.runId,
        mailboxHandle,
        cache.scannedThroughSequence,
        ORCHESTRATION_DELIVERY_BATCH_LIMIT
      ) as AudienceMetaRow[]
      if (page.length === 0) {
        break
      }
      cache.scannedThroughSequence = page.at(-1)!.sequence
      classifyUncached(page)
      for (const row of page) {
        const isConv = cache.classified.get(row.id) === true
        const entry: CachedAudienceEntry = { id: row.id, sequence: row.sequence, type: row.type }
        ;(isConv ? cache.conversation : cache.orca).set(row.id, entry)
      }
      if (page.length < ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
        break
      }
    }
  }

  const verifyUnreadIds = (ids: readonly string[]): Set<string> => {
    if (ids.length === 0) {
      return new Set()
    }
    const rows = args.db.db
      .prepare(`SELECT id FROM messages WHERE id IN (${ids.map(() => '?').join(',')}) AND read = 0`)
      .all(...ids) as { id: string }[]
    return new Set(rows.map((row) => row.id))
  }

  const selectDeliveryIds = (
    limit: number,
    wakeTypes?: MessageType[]
  ): AudienceDeliverySelection => {
    advance()
    const bucket = cache[audience]
    const entries = [...bucket.values()]
    const selected: string[] = []
    let hasMore = false
    const wakeTypeSet = wakeTypes?.length ? new Set(wakeTypes) : undefined
    let wakeTypeMatched = !wakeTypeSet
    for (let offset = 0; offset < entries.length; offset += ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
      const slice = entries.slice(offset, offset + ORCHESTRATION_DELIVERY_BATCH_LIMIT)
      const unread = verifyUnreadIds(slice.map((entry) => entry.id))
      for (const entry of slice) {
        if (!unread.has(entry.id)) {
          bucket.delete(entry.id)
          cache.classified.delete(entry.id)
          continue
        }
        if (wakeTypeSet?.has(entry.type)) {
          wakeTypeMatched = true
        }
        if (selected.length < limit) {
          selected.push(entry.id)
        } else {
          hasMore = true
        }
      }
      if (hasMore && wakeTypeMatched) {
        break
      }
    }
    return wakeTypeMatched ? { messageIds: selected, hasMore } : { messageIds: [], hasMore: false }
  }

  const loadFullMessages = (ids: readonly string[]): MessageRow[] => {
    if (ids.length === 0) {
      return []
    }
    const rows = args.db.db
      .prepare(`SELECT * FROM messages WHERE id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids) as MessageRow[]
    const byId = new Map(rows.map((row) => [row.id, row]))
    return exposeMessageListTimestamps(
      ids.map((id) => byId.get(id)).filter((row): row is MessageRow => row !== undefined)
    )
  }

  const readPeek = (limit: number, typeFilter?: MessageType[]): MessageRow[] => {
    if (!typeFilter?.length) {
      return loadFullMessages(selectDeliveryIds(limit).messageIds)
    }
    // Preserve `idx_messages_unread_current_run_type` so unrelated message types are never scanned.
    const selectedIds: string[] = []
    let afterSequence = -1
    const stmt = args.db.db.prepare(
      `SELECT ${AUDIENCE_META_COLUMNS} FROM messages INDEXED BY idx_messages_unread_current_run_type
       WHERE run_id = ? AND to_handle = ? AND read = 0
         AND delivery_contract = 'current_delivery'
         AND type IN (${typeFilter.map(() => '?').join(',')})
         AND sequence > ?
       ORDER BY sequence ASC LIMIT ?`
    )
    while (selectedIds.length < limit) {
      const page = stmt.all(
        args.runId,
        mailboxHandle,
        ...typeFilter,
        afterSequence,
        ORCHESTRATION_DELIVERY_BATCH_LIMIT
      ) as AudienceMetaRow[]
      if (page.length === 0) {
        break
      }
      afterSequence = page.at(-1)!.sequence
      classifyUncached(page)
      for (const row of page) {
        if ((cache.classified.get(row.id) === true) === wantConversation) {
          selectedIds.push(row.id)
          if (selectedIds.length >= limit) {
            break
          }
        }
      }
      if (page.length < ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
        break
      }
    }
    return loadFullMessages(selectedIds)
  }

  const filterMessages = (messages: readonly MessageRow[]): MessageRow[] => {
    classifyUncached(messages)
    return messages.filter(
      (message) => (cache.classified.get(message.id) === true) === wantConversation
    )
  }

  return { audience, filterMessages, selectDeliveryIds, readPeek }
}

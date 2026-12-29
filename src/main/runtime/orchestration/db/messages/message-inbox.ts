import { OrchestrationStore } from '../orchestration-store'
import { undeliveredInboxQuery, type UndeliveredInboxOptions } from './undelivered-inbox-query'
import { noteQuestionEdge } from './question-edges'
import {
  resetRunMailboxAudienceCache,
  schedulePruneReadMessagesFromAudienceCache
} from './run-mailbox-audience-cache'
import type { MessageType, MessageRow } from '../orchestration-records'
import { exposeMessageTimestamps, exposeMessageListTimestamps } from '../utc-timestamp'
import { addLifecycleRejectionMarker } from '../lifecycle-rejection-marker'
import type { OrchestrationDb } from '../orchestration-db'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'
import { orcaSessionAddressSql } from '../orca-session-address-sql'
import { runOwnsDirectMessageSql } from '../runs/run-coordinator-mail-routing'
import { stampQuestionTakes, type MailTaker } from './mail-taker'
import { MESSAGE_ID_UPDATE_BATCH_SIZE, captureMailboxRead } from './message-read-mailboxes'

const MESSAGE_MUTATION_SAVEPOINT = 'message_id_mutation'

function selectMessageRows(
  db: OrchestrationDb,
  suffixSql: string,
  ...params: (string | number | null)[]
): MessageRow[] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST names every column of MessageRow, enabling SyncDatabase statement caching.
  const rows = db.db
    .prepare(`SELECT ${MESSAGE_COLUMN_LIST} ${suffixSql}`)
    .all(...params) as MessageRow[]
  return exposeMessageListTimestamps(rows)
}

type MessageIds = string[] | (() => string[])

function runBatchedMessageMutation(
  db: OrchestrationDb,
  selection: MessageIds,
  sqlForPlaceholders: (placeholders: string) => string,
  leadingBindings: (string | null)[] = [],
  beforeBatch: (batch: string[]) => void = () => {},
  consuming = false
): string[] {
  if (Array.isArray(selection) && !selection.length) {
    return selection
  }
  let ids: string[]
  let notify = consuming && Array.isArray(selection) ? captureMailboxRead(db, selection) : undefined
  db.db.exec(`SAVEPOINT ${MESSAGE_MUTATION_SAVEPOINT}`)
  try {
    // Resolve conditional receipts in the very snapshot that consumes their messages.
    ids = typeof selection === 'function' ? selection() : selection
    if (consuming && typeof selection === 'function') {
      notify = captureMailboxRead(db, ids)
    }
    for (let offset = 0; offset < ids.length; offset += MESSAGE_ID_UPDATE_BATCH_SIZE) {
      const batch = ids.slice(offset, offset + MESSAGE_ID_UPDATE_BATCH_SIZE)
      const placeholders = batch.map(() => '?').join(',')
      beforeBatch(batch)
      db.db.prepare(sqlForPlaceholders(placeholders)).run(...leadingBindings, ...batch)
    }
    db.db.exec(`RELEASE ${MESSAGE_MUTATION_SAVEPOINT}`)
  } catch (error) {
    db.db.exec(`ROLLBACK TO ${MESSAGE_MUTATION_SAVEPOINT}`)
    db.db.exec(`RELEASE ${MESSAGE_MUTATION_SAVEPOINT}`)
    throw error
  }
  notify?.()
  return ids
}

function markRead(db: OrchestrationDb, ids: MessageIds, taker: MailTaker, delivered: string): void {
  const terminal = taker.kind === 'terminal' ? taker : undefined
  // A Run can change hands between redirect and first read. Never credit a successor's read.
  const consumed = runBatchedMessageMutation(
    db,
    ids,
    (placeholders) =>
      `UPDATE messages
       SET read = 1, ${delivered} pointer_enter_pending = 0, pointer_pty_id = NULL,
           pointer_process_incarnation = NULL,
           taken_for_dispatch_id = CASE WHEN read = 0 AND redirected_dispatch_id IS NOT NULL THEN (
             SELECT d.id FROM dispatch_contexts d
             WHERE d.id = messages.redirected_dispatch_id
               AND CASE
                 WHEN d.assignee_orca_session_id IS NOT NULL THEN d.assignee_orca_session_id = ?
                 ELSE d.process_incarnation = ? AND (d.assignee_handle = ? OR d.id = ?)
               END
               AND (messages.from_handle IN (
                 'run:' || d.run_id, 'dispatch:' || d.creator_dispatch_id, d.creator_handle,
                 ${orcaSessionAddressSql('d.creator_orca_session_id')}
               ) OR EXISTS (
                 SELECT 1 FROM run_coordinator_handles c
                 WHERE c.run_id = d.run_id AND c.terminal_handle = messages.from_handle
               ))
           ) ELSE taken_for_dispatch_id END
       WHERE id IN (${placeholders})`,
    [
      taker.kind === 'session' ? taker.sessionId : null,
      terminal?.processIncarnation ?? null,
      terminal?.handle ?? null,
      terminal?.remintedDispatchId ?? null
    ],
    (batch) => stampQuestionTakes(db, batch, taker, { inTurn: true }),
    true
  )
  schedulePruneReadMessagesFromAudienceCache(db, consumed)
}

export class MessageInboxStore extends OrchestrationStore {
  hasUnreadMessages(toHandle: string): boolean {
    return (
      this.db
        .prepare(
          `SELECT 1 FROM messages
         WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'
         LIMIT 1`
        )
        .get(toHandle) !== undefined
    )
  }

  getUnreadMessages(
    toHandle: string,
    types?: MessageType[],
    options?: { excludeRunOwnedDirect?: boolean }
  ): MessageRow[] {
    const typeSql = types?.length ? ` AND type IN (${types.map(() => '?').join(',')})` : ''
    const runOwnedSql = options?.excludeRunOwnedDirect
      ? ` AND NOT ${runOwnsDirectMessageSql('messages')}`
      : ''
    return selectMessageRows(
      this.orchestration,
      `FROM messages
         WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'${typeSql}${runOwnedSql}
         ORDER BY sequence`,
      toHandle,
      ...(types ?? [])
    )
  }

  convertLifecycleMessageToRejection(
    messageId: string,
    code: string,
    reason: string
  ): MessageRow | undefined
  convertLifecycleMessageToRejection(
    message: MessageRow,
    replacement: {
      to: string
      dispatchId: string
      subject: string
      body: string
      payload: string
      priority: string
    }
  ): MessageRow | undefined
  convertLifecycleMessageToRejection(
    source: string | MessageRow,
    rejection:
      | string
      | {
          to: string
          dispatchId: string
          subject: string
          body: string
          payload: string
          priority: string
        },
    reason?: string
  ): MessageRow | undefined {
    const messageId = typeof source === 'string' ? source : source.id
    return this.notifyCrewAfter('convertLifecycleMessageToRejection', messageId, () => {
      const replacement = typeof rejection === 'string' ? undefined : rejection
      const message = typeof source === 'string' ? this.getMessageById(source) : source
      if (
        !message ||
        !['worker_done', 'heartbeat', 'escalation', 'decision_gate'].includes(message.type)
      ) {
        return replacement ? undefined : message
      }

      const originalBody = message.body
        ? `

Original body:
${message.body}`
        : ''
      const body =
        replacement?.body ?? `Orca rejected this ${message.type}: ${reason}${originalBody}`
      const payload =
        typeof rejection === 'string'
          ? addLifecycleRejectionMarker(message.payload, rejection, reason ?? '')
          : rejection.payload
      const rewritten = this.db
        .prepare(
          `UPDATE messages
       SET type = CASE WHEN type IN ('escalation', 'decision_gate') THEN 'status' ELSE type END,
           priority = ?, subject = ?, body = ?, payload = ?,
           read = CASE WHEN ?5 THEN 0 ELSE read END,
           delivered_at = CASE WHEN ?5 THEN NULL ELSE delivered_at END
       WHERE id = ? AND (NOT ?5 OR (
         to_handle = ? AND type = 'worker_done' AND payload IS NOT ?4
         AND EXISTS (SELECT 1 FROM message_dispatch_provenance p
           WHERE p.message_id = messages.id AND p.dispatch_id = ?)
       ))`
        )
        .run(
          replacement?.priority ?? 'high',
          replacement?.subject ?? `Rejected ${message.type}: ${message.subject}`,
          body,
          payload,
          replacement ? 1 : 0,
          messageId,
          replacement?.to ?? null,
          replacement?.dispatchId ?? null
        )
      if (!rewritten.changes) {
        return undefined
      }
      // Cached readers hold its old type and priority, or have scanned past its new place.
      if (replacement || message.read === 0) {
        resetRunMailboxAudienceCache(this.orchestration, message.to_handle)
        resetRunMailboxAudienceCache(this.orchestration, `direct:${message.to_handle}`)
      }
      return this.getMessageById(messageId)
    })
  }

  // delivered_at prevents push replay; only explicit check sets read.
  getUndeliveredUnreadMessages(
    toHandle: string,
    types?: MessageType[],
    options?: UndeliveredInboxOptions
  ): MessageRow[] {
    const query = undeliveredInboxQuery(toHandle, types, options)
    return selectMessageRows(this.orchestration, query.sql, ...query.params)
  }

  getUndeliveredUnreadSequence(
    toHandle: string,
    options: UndeliveredInboxOptions
  ): number | undefined {
    const query = undeliveredInboxQuery(toHandle, undefined, {
      ...options,
      newestFirst: true,
      limit: 1
    })
    const row = this.db.prepare(`SELECT sequence ${query.sql}`).get(...query.params)
    return typeof row?.sequence === 'number' ? row.sequence : undefined
  }

  getUndeliveredUnreadMailboxHandles(): string[] {
    return (
      this.db
        .prepare(
          `SELECT DISTINCT to_handle FROM messages
         WHERE read = 0 AND delivered_at IS NULL
           AND pointer_enter_pending = 0
           AND delivery_contract = 'current_delivery'`
        )
        .all() as { to_handle: string }[]
    ).map((row) => row.to_handle)
  }

  getAllMessages(toHandle: string, limit = 20): MessageRow[] {
    return this.getAllMessagesForHandle(toHandle, limit)
  }

  getMessageById(id: string): MessageRow | undefined {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the column list names every column of the row type, and a missing one fails compilation.
    const message = this.db
      .prepare(`SELECT ${MESSAGE_COLUMN_LIST} FROM messages WHERE id = ?`)
      .get(id) as MessageRow | undefined
    return message ? exposeMessageTimestamps(message) : undefined
  }

  /** The question `dispatchId`'s worker asked, whether by ask or by send. */
  getQuestionAskedBy(messageId: string, dispatchId: string): MessageRow | undefined {
    return selectMessageRows(
      this.orchestration,
      `FROM messages WHERE id = ?1 AND type = 'question' AND (
         EXISTS (SELECT 1 FROM question_threads WHERE message_id = ?1 AND dispatch_id = ?2)
         OR EXISTS (
           SELECT 1 FROM message_dispatch_provenance WHERE message_id = ?1 AND dispatch_id = ?2))`,
      messageId,
      dispatchId
    )[0]
  }

  /** Unread mail whose generated id carries `idPrefix`. */
  getUnreadMessagesByIdPrefix(idPrefix: string): MessageRow[] {
    return selectMessageRows(
      this.orchestration,
      "FROM messages WHERE id > ?1 || '_' AND id < ?1 || '_~' AND read = 0",
      idPrefix
    )
  }

  /** `taker` is who this read hands any agent question to, stamped in the same write. */
  markAsRead(ids: string[], taker: MailTaker): void {
    markRead(this.orchestration, ids, taker, '')
  }

  markAsDelivered(ids: string[], mailboxHandle: string): void {
    noteQuestionEdge({ kind: 'mail', ids })
    runBatchedMessageMutation(
      this.orchestration,
      ids,
      (placeholders) =>
        `UPDATE messages
       SET delivered_at = datetime('now'), pointer_enter_pending = 0,
           pointer_pty_id = NULL, pointer_process_incarnation = NULL
       WHERE to_handle = ? AND id IN (${placeholders})`,
      [mailboxHandle]
    )
  }

  markAsUndelivered(ids: string[]): void {
    runBatchedMessageMutation(
      this.orchestration,
      ids,
      (placeholders) =>
        `UPDATE messages
       SET delivered_at = NULL, pointer_enter_pending = 0, pointer_pty_id = NULL,
           pointer_process_incarnation = NULL
       WHERE read = 0 AND id IN (${placeholders})`
    )
  }

  areUnreadMessages(toHandle: string, ids: string[]): boolean {
    let matched = 0
    for (let offset = 0; offset < ids.length; offset += MESSAGE_ID_UPDATE_BATCH_SIZE) {
      const batch = ids.slice(offset, offset + MESSAGE_ID_UPDATE_BATCH_SIZE)
      const placeholders = batch.map(() => '?').join(',')
      const row = this.db
        .prepare(
          `SELECT COUNT(*) AS count FROM messages INDEXED BY idx_messages_id
         WHERE to_handle = ? AND read = 0 AND delivery_contract = 'current_delivery'
           AND id IN (${placeholders})`
        )
        .get(toHandle, ...batch) as { count: number }
      matched += row.count
    }
    return matched === ids.length
  }

  // Superseded lifecycle mail must not be consumed or injected after Dispatch settlement.
  markAsReadAndDelivered(ids: MessageIds, taker: MailTaker) {
    markRead(
      this.orchestration,
      ids,
      taker,
      "delivered_at = COALESCE(delivered_at, datetime('now')),"
    )
  }

  // History reads include all messages without marking them read.
  getAllMessagesForHandle(
    toHandle: string,
    limit = 100,
    types?: MessageType[],
    runId?: string
  ): MessageRow[] {
    const typed = types && types.length > 0
    const typeFilter = typed ? `AND type IN (${types.map(() => '?').join(',')})` : ''
    const typeArgs = typed ? types : []
    // Why: splitting runId lets SQLite walk idx_messages_(run_)to_handle_sequence in order without a temp B-tree sort.
    const hasRunId = runId != null
    const sql = hasRunId
      ? `SELECT ${MESSAGE_COLUMN_LIST} FROM messages WHERE run_id = ? AND to_handle = ? ${typeFilter} ORDER BY sequence DESC LIMIT ?`
      : `SELECT ${MESSAGE_COLUMN_LIST} FROM messages WHERE to_handle = ? ${typeFilter} ORDER BY sequence DESC LIMIT ?`
    const args = hasRunId ? [runId, toHandle, ...typeArgs, limit] : [toHandle, ...typeArgs, limit]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: MESSAGE_COLUMN_LIST names every column of MessageRow, enabling SyncDatabase statement caching.
    return exposeMessageListTimestamps(this.db.prepare(sql).all(...args) as MessageRow[])
  }

  /** A null `toHandle` reads every mailbox: a follow-up's claim moves its worker's mail. */
  getThreadMessagesFor(threadId: string, toHandle: string | null, afterSequence = 0): MessageRow[] {
    return selectMessageRows(
      this.orchestration,
      'FROM messages WHERE thread_id = ?1 AND (?2 IS NULL OR to_handle = ?2) AND sequence > ?3 ORDER BY sequence ASC',
      threadId,
      toHandle,
      afterSequence
    )
  }
}

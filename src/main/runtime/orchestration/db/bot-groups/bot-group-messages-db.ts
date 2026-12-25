import { BotGroupMessageSchema } from '../../../../../shared/bots/bot-group-schema'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { BotGroupMessage, BotGroupTurn } from '../../../../../shared/bots/bot-group'
import * as roomMail from '../../../../../shared/bots/bot-group-room-mail'
import type { OrchestrationDb, OrchestrationDbConnection } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'
import { MESSAGE_ID_UPDATE_BATCH_SIZE } from '../messages/message-read-mailboxes'

const MessageRecordSchema = lazyZodSchema(() => BotGroupMessageSchema.omit({ sequence: true }))
const ALIASED_MESSAGE_COLUMNS = MESSAGE_COLUMN_LIST.split(', ')
  .map((column) => `m.${column}`)
  .join(', ')

export function runBotGroupTransaction(this: OrchestrationDbConnection, work: () => void): void {
  this.db.exec('SAVEPOINT bot_group_write')
  try {
    work()
    this.db.exec('RELEASE bot_group_write')
  } catch (error) {
    this.db.exec('ROLLBACK TO bot_group_write')
    this.db.exec('RELEASE bot_group_write')
    throw error
  }
}

export type PendingGroupTurn = { message: BotGroupMessage; turn: BotGroupTurn }
export type UnreadBotGroupRoomMailRow = { id: string; thread_id: string | null }

function messageRowFromDb(
  conn: OrchestrationDbConnection,
  row: Record<string, unknown>
): BotGroupMessage {
  const message = MessageRecordSchema.parse(JSON.parse(String(row.record)))
  const workers = conn.db.prepare(
    'SELECT dispatch_id FROM bot_group_worker_operations WHERE operation_id = ? ORDER BY rowid'
  )
  return {
    ...message,
    sequence: Number(row.sequence),
    turns: message.turns.map(({ workerDispatchIds: _stored, ...turn }) => {
      const dispatchIds = workers.all(turn.operationId).map((worker) => String(worker.dispatch_id))
      return dispatchIds.length > 0 ? { ...turn, workerDispatchIds: dispatchIds } : turn
    })
  }
}

function linkOperation(
  conn: OrchestrationDbConnection,
  operationId: string,
  messageId: string
): void {
  conn.db
    .prepare('INSERT INTO bot_group_operations(operation_id, message_id) VALUES (?, ?)')
    .run(operationId, messageId)
}

export function listBotGroupMessages(
  this: OrchestrationDbConnection,
  groupId: string,
  limit = 40,
  beforeSequence = Number.MAX_SAFE_INTEGER
): BotGroupMessage[] {
  return this.db
    .prepare(
      'SELECT sequence, record FROM bot_group_messages WHERE group_id = ? AND sequence < ? ORDER BY sequence DESC LIMIT ?'
    )
    .all(groupId, beforeSequence, limit)
    .toReversed()
    .map((row) => messageRowFromDb(this, row))
}

export function listBotGroupRoomMessages(
  this: OrchestrationDbConnection,
  groupId: string,
  threadId: string | undefined,
  limit = 40,
  beforeSequence = Number.MAX_SAFE_INTEGER
): BotGroupMessage[] {
  return this.db
    .prepare(
      `SELECT sequence, record FROM bot_group_messages WHERE group_id = ? AND sequence < ?
         AND coalesce(json_extract(record, '$.threadId'), '') = ? ORDER BY sequence DESC LIMIT ?`
    )
    .all(groupId, beforeSequence, threadId ?? '', limit)
    .toReversed()
    .map((row) => messageRowFromDb(this, row))
}

export function getBotGroupMessage(
  this: OrchestrationDbConnection,
  id: string
): BotGroupMessage | null {
  const row = this.db
    .prepare('SELECT sequence, group_id, record FROM bot_group_messages WHERE id = ?')
    .get(id)
  const message = row && messageRowFromDb(this, row)
  return message?.id === id && message.groupId === row?.group_id ? message : null
}

export function getBotGroupRemoteAskMessage(
  this: OrchestrationDbConnection,
  requestId: string
): BotGroupMessage | null {
  const row = this.db
    .prepare('SELECT message_id FROM bot_group_remote_asks WHERE request_id = ?')
    .get(requestId)
  return row ? getBotGroupMessage.call(this, String(row.message_id)) : null
}

export function getBotGroupOperationMessage(
  this: OrchestrationDbConnection,
  operationId: string
): BotGroupMessage | null {
  const row = this.db
    .prepare('SELECT message_id FROM bot_group_operations WHERE operation_id = ?')
    .get(operationId)
  return row ? getBotGroupMessage.call(this, String(row.message_id)) : null
}

export function appendBotGroupMessage(
  this: OrchestrationDbConnection,
  message: Omit<BotGroupMessage, 'sequence'>,
  contexts = new Map<string, string>()
): BotGroupMessage {
  runBotGroupTransaction.call(this, () => {
    this.db
      .prepare('INSERT INTO bot_group_messages(id, group_id, record) VALUES (?, ?, ?)')
      .run(message.id, message.groupId, JSON.stringify(message))
    for (const { requestId } of message.remoteAsks ?? []) {
      this.db
        .prepare(
          'INSERT OR IGNORE INTO bot_group_remote_asks(request_id, message_id) VALUES (?, ?)'
        )
        .run(requestId, message.id)
    }
    for (const { operationId } of message.turns) {
      linkOperation(this, operationId, message.id)
      const context = contexts.get(operationId)
      if (context !== undefined) {
        this.db
          .prepare(
            'INSERT INTO bot_group_pending(operation_id, group_id, context) VALUES (?, ?, ?)'
          )
          .run(operationId, message.groupId, context)
      }
    }
  })
  const stored = getBotGroupMessage.call(this, message.id)
  if (!stored) {
    throw new Error('The group message was not stored.')
  }
  return stored
}

export function updateBotGroupMessage(
  this: OrchestrationDbConnection,
  { sequence: _sequence, ...message }: BotGroupMessage
): void {
  const turns = message.turns.map(({ workerDispatchIds: _workers, ...turn }) => turn)
  this.db
    .prepare('UPDATE bot_group_messages SET record = ? WHERE id = ? AND group_id = ?')
    .run(JSON.stringify({ ...message, turns }), message.id, message.groupId)
}

export function retargetBotGroupMessage(
  this: OrchestrationDbConnection,
  messageId: string,
  operationId: string
): void {
  const message = getBotGroupMessage.call(this, messageId)
  if (!message?.turns[0]) {
    return
  }
  runBotGroupTransaction.call(this, () => {
    const { error: _error, failure: _failure, ...turn } = message.turns[0]
    updateBotGroupMessage.call(this, { ...message, turns: [{ ...turn, operationId }] })
    linkOperation(this, operationId, messageId)
  })
}

export function bindBotGroupWorker(
  this: OrchestrationDbConnection,
  dispatchId: string,
  operationId: string
): void {
  this.db
    .prepare(
      'INSERT OR IGNORE INTO bot_group_worker_operations(dispatch_id, operation_id) VALUES (?, ?)'
    )
    .run(dispatchId, operationId)
}

export function getBotGroupWorkerOperation(
  this: OrchestrationDbConnection,
  dispatchId: string
): string | null {
  const row = this.db
    .prepare('SELECT operation_id FROM bot_group_worker_operations WHERE dispatch_id = ?')
    .get(dispatchId)
  return row ? String(row.operation_id) : null
}

export function listPendingBotGroupTurns(this: OrchestrationDbConnection): PendingGroupTurn[] {
  return this.db
    .prepare('SELECT operation_id FROM bot_group_pending')
    .all()
    .flatMap((row) => {
      const message = getBotGroupOperationMessage.call(this, String(row.operation_id))
      const turn = message?.turns.find((turn) => turn.operationId === row.operation_id)
      return message && turn ? [{ message, turn }] : []
    })
}

export function getBotGroupPendingContext(
  this: OrchestrationDbConnection,
  operationId: string
): string | null {
  const row = this.db
    .prepare('SELECT context FROM bot_group_pending WHERE operation_id = ?')
    .get(operationId)
  return row ? String(row.context) : null
}

export function markBotGroupOperationsDelivered(
  this: OrchestrationDbConnection,
  operationIds: readonly string[]
): void {
  const remove = this.db.prepare('DELETE FROM bot_group_pending WHERE operation_id = ?')
  for (const operationId of operationIds) {
    remove.run(operationId)
  }
}

export function findBotGroupMailLine(
  this: OrchestrationDbConnection,
  sessionId: string,
  mailId: string
): BotGroupMessage | null {
  const prefix = `mail:${sessionId}:`
  const id = this.db
    .prepare(
      `SELECT id FROM bot_group_messages WHERE id >= ? AND id < ? AND instr(id, ?) > 0
       ORDER BY sequence DESC`
    )
    .all(prefix, `${prefix}\uffff`, mailId)
    .map((row) => String(row.id))
    .find((candidate) =>
      candidate.slice(prefix.length).split('#', 1)[0]?.split(',').includes(mailId)
    )
  return id ? getBotGroupMessage.call(this, id) : null
}

export function listBotGroupRemoteAnswerMessages(
  this: OrchestrationDb,
  address: string,
  environmentId: string,
  requestId: string
): MessageRow[] {
  // Explicit column list enables SyncDatabase statement caching across repeated ask lookups.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ALIASED_MESSAGE_COLUMNS projects every MessageRow column.
  return this.db
    .prepare(
      `SELECT ${ALIASED_MESSAGE_COLUMNS} FROM messages m
       JOIN peer_mail_messages p ON p.message_id = m.id
       JOIN peer_mail_conversations c ON c.conversation_id = p.conversation_id
       WHERE c.role = 'home' AND c.local_party = ? AND c.environment_id = ?
         AND m.to_handle = ? AND m.thread_id = ?
       ORDER BY m.sequence`
    )
    .all(address, environmentId, address, requestId) as MessageRow[]
}

export type UnreadBotGroupRemoteAnswerRow = Pick<
  MessageRow,
  'id' | 'sequence' | 'thread_id' | 'payload' | 'body' | 'read'
> & { environment_id: string }

/** The still unread rows among `ids` that came back to this room, in the order they arrived; read by
 *  id, so an ask's earlier answers cost a later one nothing. */
export function listUnreadBotGroupRemoteAnswerMessages(
  this: OrchestrationDb,
  address: string,
  ids: readonly string[]
): UnreadBotGroupRemoteAnswerRow[] {
  const rows: UnreadBotGroupRemoteAnswerRow[] = []
  for (let offset = 0; offset < ids.length; offset += MESSAGE_ID_UPDATE_BATCH_SIZE) {
    const batch = ids.slice(offset, offset + MESSAGE_ID_UPDATE_BATCH_SIZE)
    const statement = this.db.prepare(
      `SELECT m.id, m.sequence, m.thread_id, m.payload, m.body, m.read, c.environment_id
       FROM messages m INDEXED BY idx_messages_id
       CROSS JOIN peer_mail_messages p ON p.message_id = m.id
       CROSS JOIN peer_mail_conversations c ON c.conversation_id = p.conversation_id
       WHERE m.id IN (${batch.map(() => '?').join(',')}) AND m.to_handle = ? AND m.read = 0
         AND c.role = 'home' AND c.local_party = ?`
    )
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query projects exactly the narrow row shape.
    const page = statement.all(...batch, address, address) as UnreadBotGroupRemoteAnswerRow[]
    rows.push(...page)
  }
  return rows.sort((a, b) => a.sequence - b.sequence)
}

export function listUnreadBotGroupRoomMail(
  this: OrchestrationDb,
  address: string
): UnreadBotGroupRoomMailRow[] {
  // Preserve node:sqlite's returned rows so unread backlog processing does not copy every row.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query projects exactly the narrow row shape.
  return this.db
    .prepare('SELECT id, thread_id FROM messages WHERE to_handle = ? AND read = 0')
    .all(address) as UnreadBotGroupRoomMailRow[]
}

export function listBotGroupIdsWithUnreadRoomMail(this: OrchestrationDb): string[] {
  // Seek past each address's history in idx_inbox, including mail for rooms since deleted.
  const next = this.db.prepare('SELECT min(to_handle) AS addr FROM messages WHERE to_handle > ?')
  const unread = this.db.prepare('SELECT 1 FROM messages WHERE to_handle = ? AND read = 0 LIMIT 1')
  const groupIds: string[] = []
  let address = roomMail.botGroupRoomMailAddress('')
  for (;;) {
    address = String(next.get(address)?.addr ?? '')
    const id = roomMail.botGroupOfRoomMailAddress(address)
    if (!id) {
      return groupIds
    }
    if (unread.get(address)) {
      groupIds.push(id)
    }
  }
}

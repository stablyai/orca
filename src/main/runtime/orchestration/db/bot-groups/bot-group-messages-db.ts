import { BotGroupMessageSchema } from '../../../../../shared/bots/bot-group-schema'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { BotGroupMessage, BotGroupTurn } from '../../../../../shared/bots/bot-group'
import type { OrchestrationDb, OrchestrationDbConnection } from '../orchestration-db'
import { BotGroupRoutingField, type BotGroupRoutingRecord } from './bot-group-routing-record'
import type {
  listBotGroupIdsWithUnreadRoomMail,
  listBotGroupRemoteAnswerMessages
} from './bot-group-peer-mail-db'

import {
  moveBotGroupTurnAttachments,
  advanceBotGroupPlacementRevision
} from './bot-group-display-placement-db'
import { runBotGroupTransaction } from './bot-group-transaction-db'

export { runBotGroupTransaction } from './bot-group-transaction-db'

const MessageRecordSchema = lazyZodSchema(() => BotGroupMessageSchema.omit({ sequence: true }))

export type PendingGroupTurn = { message: BotGroupMessage; turn: BotGroupTurn }
export type UnreadBotGroupRoomMailRow = { id: string; thread_id: string | null }
type StoredMessage = BotGroupMessage & { routing?: BotGroupRoutingRecord }

function messageRowFromDb(
  conn: OrchestrationDbConnection,
  row: Record<string, unknown>,
  includeRouting = false
): StoredMessage {
  const raw: unknown = JSON.parse(String(row.record))
  const message = MessageRecordSchema.parse(raw)
  const routing = includeRouting ? BotGroupRoutingField.parse(raw).routing : undefined
  const workers = conn.db.prepare(
    'SELECT dispatch_id FROM bot_group_worker_operations WHERE operation_id = ? ORDER BY rowid'
  )
  return {
    ...message,
    ...(routing ? { routing } : {}),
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
  beforeSequence = Number.MAX_SAFE_INTEGER,
  unfinishedRouting = false
): BotGroupMessage[] {
  return this.db
    .prepare(
      `SELECT sequence, record FROM bot_group_messages WHERE group_id = ? AND sequence < ?
         ${unfinishedRouting ? "AND json_extract(record, '$.routing.receipt.stage') <> 'done'" : ''}
         ORDER BY sequence DESC LIMIT ?`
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
  beforeSequence = Number.MAX_SAFE_INTEGER,
  topicSearch?: { needles: readonly string[]; fromSequence: number }
): BotGroupMessage[] {
  return this.db
    .prepare(
      `SELECT sequence, record FROM bot_group_messages WHERE group_id = ? AND sequence < ?
         AND coalesce(json_extract(record, '$.threadId'), '') = ?
         ${
           topicSearch
             ? `AND sequence >= ?
           AND json_extract(record, '$.author.kind') = 'owner'
           AND (json_extract(record, '$.displayPlacement.kind') = 'root'
             OR (json_type(record, '$.displayPlacement') IS NULL AND json_type(record, '$.rootRequestId') IS NULL))
           AND EXISTS (SELECT 1 FROM json_each(?) WHERE instr(lower(json_extract(record, '$.text')), value) > 0)`
             : ''
         }
         ORDER BY sequence DESC LIMIT ?`
    )
    .all(
      groupId,
      beforeSequence,
      threadId ?? '',
      ...(topicSearch ? [topicSearch.fromSequence, JSON.stringify(topicSearch.needles)] : []),
      limit
    )
    .toReversed()
    .map((row) => messageRowFromDb(this, row))
}

export function getBotGroupMessage(
  this: OrchestrationDbConnection,
  id: string,
  includeRouting = false
): StoredMessage | null {
  const row = this.db
    .prepare('SELECT sequence, record FROM bot_group_messages WHERE id = ?')
    .get(id)
  return row ? messageRowFromDb(this, row, includeRouting) : null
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
  operationId: string,
  includeRouting = false
): StoredMessage | null {
  const row = this.db
    .prepare('SELECT message_id FROM bot_group_operations WHERE operation_id = ?')
    .get(operationId)
  return row ? getBotGroupMessage.call(this, String(row.message_id), includeRouting) : null
}

export function appendBotGroupMessage(
  this: OrchestrationDbConnection,
  message: Omit<StoredMessage, 'sequence'>,
  contexts = new Map<string, string>()
): BotGroupMessage {
  runBotGroupTransaction.call(this, () => {
    this.db
      .prepare('INSERT INTO bot_group_messages(id, group_id, record) VALUES (?, ?, ?)')
      .run(message.id, message.groupId, JSON.stringify(message))
    reserveBotGroupDeliveries(this, message, contexts, message.routing?.operationId)
  })
  const stored = getBotGroupMessage.call(this, message.id)
  if (!stored) {
    throw new Error('The group message was not stored.')
  }
  return stored
}

export function reserveBotGroupDeliveries(
  { db }: OrchestrationDbConnection,
  message: Pick<BotGroupMessage, 'id' | 'groupId' | 'turns' | 'remoteAsks'>,
  contexts: ReadonlyMap<string, string>,
  routerOperationId?: string
): void {
  for (const { requestId } of message.remoteAsks ?? []) {
    db.prepare(
      'INSERT OR IGNORE INTO bot_group_remote_asks(request_id, message_id) VALUES (?, ?)'
    ).run(requestId, message.id)
  }
  const operationIds = message.turns.map(({ operationId }) => operationId)
  if (routerOperationId) {
    operationIds.push(`route:${routerOperationId}`)
  }
  for (const operationId of operationIds) {
    linkOperation({ db }, operationId, message.id)
    const context = contexts.get(operationId)
    if (context !== undefined) {
      db.prepare(
        'INSERT INTO bot_group_pending(operation_id, group_id, context) VALUES (?, ?, ?)'
      ).run(operationId, message.groupId, context)
    }
  }
}

export function updateBotGroupMessage(
  this: OrchestrationDbConnection,
  {
    sequence: _sequence,
    displayPlacement: _placement,
    reportOperationId: _reportOperationId,
    routing: _routing,
    ...message
  }: StoredMessage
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
  if (!message?.turns[0] || message.turns[0].operationId === operationId) {
    return
  }
  runBotGroupTransaction.call(this, () => {
    const { error: _error, failure: _failure, ...turn } = message.turns[0]
    updateBotGroupMessage.call(this, { ...message, turns: [{ ...turn, operationId }] })
    linkOperation(this, operationId, messageId)
    moveBotGroupTurnAttachments(this, message, turn.operationId, operationId)
    advanceBotGroupPlacementRevision(this, message.groupId)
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

export type BotGroupMessagesDbMethods = {
  listBotGroupMessages: typeof listBotGroupMessages
  listBotGroupRoomMessages: typeof listBotGroupRoomMessages
  getBotGroupMessage: typeof getBotGroupMessage
  getBotGroupRemoteAskMessage: typeof getBotGroupRemoteAskMessage
  getBotGroupOperationMessage: typeof getBotGroupOperationMessage
  appendBotGroupMessage: typeof appendBotGroupMessage
  updateBotGroupMessage: typeof updateBotGroupMessage
  retargetBotGroupMessage: typeof retargetBotGroupMessage
  bindBotGroupWorker: typeof bindBotGroupWorker
  getBotGroupWorkerOperation: typeof getBotGroupWorkerOperation
  listPendingBotGroupTurns: typeof listPendingBotGroupTurns
  getBotGroupPendingContext: typeof getBotGroupPendingContext
  markBotGroupOperationsDelivered: typeof markBotGroupOperationsDelivered
  findBotGroupMailLine: typeof findBotGroupMailLine
  listBotGroupRemoteAnswerMessages: typeof listBotGroupRemoteAnswerMessages
  listUnreadBotGroupRoomMail: typeof listUnreadBotGroupRoomMail
  listBotGroupIdsWithUnreadRoomMail: typeof listBotGroupIdsWithUnreadRoomMail
}

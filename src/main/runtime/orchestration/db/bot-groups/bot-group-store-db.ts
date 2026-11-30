import {
  BotGroupLatestSchema,
  BotGroupMessageSchema,
  BotGroupSchema,
  LegacyBotGroupSchema,
  type LegacyBotGroup
} from '../../../../../shared/bots/bot-group-schema'
import type {
  BotGroup,
  BotGroupLatest,
  BotGroupMessage,
  BotGroupTurn
} from '../../../../../shared/bots/bot-group'
import { botGroupRoomMailAddress } from '../../../../../shared/bots/bot-group-room-mail'
import { createBotGroupTables, withoutClearedRoster } from '../../../../bots/bot-group-store-tables'
import type Database from '../../../../sqlite/sync-database'
import type { OrchestrationDb } from '../orchestration-db'
import type { MessageRow } from '../orchestration-records'

const MessageRecordSchema = BotGroupMessageSchema.omit({ sequence: true })

export type PendingGroupTurn = { message: BotGroupMessage; turn: BotGroupTurn }
export type BotGroupLatestOrder = { post: number } | { after: number; reply: number }
export type UnreadBotGroupRoomMailRow = { id: string; thread_id: string | null }

export type BotGroupDatabaseConnection = { db: Database }

function messageRowFromDb(db: Database, row: Record<string, unknown>): BotGroupMessage {
  const message = MessageRecordSchema.parse(JSON.parse(String(row.record)))
  const workers = db.prepare(
    'SELECT dispatch_id FROM bot_group_worker_operations WHERE operation_id = ? ORDER BY rowid'
  )
  return {
    ...message,
    sequence: Number(row.sequence),
    turns: message.turns.map(({ workerDispatchIds: _stored, ...turn }) => {
      const dispatchIds = workers
        .all(turn.operationId)
        .map((worker) => String(worker.dispatch_id))
      return dispatchIds.length > 0 ? { ...turn, workerDispatchIds: dispatchIds } : turn
    })
  }
}

function readRecords(db: Database): unknown[] {
  return db
    .prepare('SELECT record FROM bot_groups ORDER BY rowid')
    .all()
    .map((row) => JSON.parse(String(row.record)))
}

function linkOperation(db: Database, operationId: string, messageId: string): void {
  db.prepare('INSERT INTO bot_group_operations(operation_id, message_id) VALUES (?, ?)').run(
    operationId,
    messageId
  )
}

export function ensureBotGroupTables(this: BotGroupDatabaseConnection): boolean {
  return createBotGroupTables(this.db)
}

export function listBotGroups(this: BotGroupDatabaseConnection): BotGroup[] {
  return readRecords(this.db).flatMap((record) => {
    const group = BotGroupSchema.safeParse(record).data
    return group ? [withoutClearedRoster(group)] : []
  })
}

export function listBotGroupListing(this: BotGroupDatabaseConnection): BotGroup[] {
  const rows = new Map(
    this.db
      .prepare('SELECT group_id, sidebar_order, latest FROM bot_group_sidebar')
      .all()
      .map((row) => [String(row.group_id), row])
  )
  return listBotGroups.call(this).map((group) => {
    const row = rows.get(group.id)
    const latest = row?.latest
      ? BotGroupLatestSchema.safeParse(JSON.parse(String(row.latest)))
      : null
    return {
      ...group,
      ...(typeof row?.sidebar_order === 'number' ? { sidebarOrder: row.sidebar_order } : {}),
      ...(latest?.success ? { latest: latest.data } : {})
    }
  })
}

export function setBotGroupSidebarOrder(
  this: BotGroupDatabaseConnection,
  groupId: string,
  sidebarOrder: number
): void {
  this.db
    .prepare(
      'INSERT INTO bot_group_sidebar(group_id, sidebar_order) VALUES (?, ?) ON CONFLICT(group_id) DO UPDATE SET sidebar_order = excluded.sidebar_order'
    )
    .run(groupId, sidebarOrder)
}

export function setBotGroupLatest(
  this: BotGroupDatabaseConnection,
  groupId: string,
  latest: BotGroupLatest,
  order: BotGroupLatestOrder
): boolean {
  const text = latest.text.replace(/\s+/g, ' ').trim().slice(0, 500)
  const sequence = 'post' in order ? order.post : order.after
  const tie = 'post' in order ? -1 : order.reply
  const result = this.db
    .prepare(
      `INSERT INTO bot_group_sidebar(group_id, latest) VALUES (?, ?) ON CONFLICT(group_id) DO UPDATE SET latest = excluded.latest
       WHERE latest IS NULL
         OR coalesce(json_extract(latest, '$.sequence'), -1) < json_extract(excluded.latest, '$.sequence')
         OR (coalesce(json_extract(latest, '$.sequence'), -1) = json_extract(excluded.latest, '$.sequence')
             AND coalesce(json_extract(latest, '$.tie'), -1) < json_extract(excluded.latest, '$.tie'))`
    )
    .run(groupId, JSON.stringify({ ...latest, text, sequence, tie }))
  return Number(result.changes) > 0
}

export function listLegacyBotGroups(this: BotGroupDatabaseConnection): LegacyBotGroup[] {
  return readRecords(this.db).flatMap((record) =>
    BotGroupSchema.safeParse(record).success
      ? []
      : (LegacyBotGroupSchema.safeParse(record).data ?? [])
  )
}

export function getBotGroup(this: BotGroupDatabaseConnection, id: string): BotGroup {
  const row = this.db.prepare('SELECT record FROM bot_groups WHERE id = ?').get(id)
  if (!row) {
    throw new Error('Group not found.')
  }
  return withoutClearedRoster(BotGroupSchema.parse(JSON.parse(String(row.record))))
}

export function botGroupExists(this: BotGroupDatabaseConnection, groupId: string): boolean {
  return this.db.prepare('SELECT 1 FROM bot_groups WHERE id = ?').get(groupId) !== undefined
}

export function putBotGroup(this: BotGroupDatabaseConnection, group: BotGroup): void {
  this.db
    .prepare(
      'INSERT INTO bot_groups(id, record) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET record = excluded.record'
    )
    .run(group.id, JSON.stringify({ ...group, remoteMembers: group.remoteMembers ?? [] }))
}

export function runBotGroupTransaction(this: BotGroupDatabaseConnection, work: () => void): void {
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

export function deleteBotGroup(this: BotGroupDatabaseConnection, groupId: string): void {
  const ofGroup = 'SELECT id FROM bot_group_messages WHERE group_id = ?'
  const operations = `SELECT operation_id FROM bot_group_operations WHERE message_id IN (${ofGroup})`
  runBotGroupTransaction.call(this, () => {
    for (const statement of [
      `DELETE FROM bot_group_worker_operations WHERE operation_id IN (${operations})`,
      `DELETE FROM bot_group_operations WHERE message_id IN (${ofGroup})`,
      `DELETE FROM bot_group_remote_asks WHERE message_id IN (${ofGroup})`,
      'DELETE FROM bot_group_pending WHERE group_id = ?',
      'DELETE FROM bot_group_messages WHERE group_id = ?',
      'DELETE FROM bot_group_sidebar WHERE group_id = ?',
      'DELETE FROM bot_groups WHERE id = ?'
    ]) {
      this.db.prepare(statement).run(groupId)
    }
  })
}

export function listBotGroupMessages(
  this: BotGroupDatabaseConnection,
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
    .map((row) => messageRowFromDb(this.db, row))
}

export function listBotGroupRoomMessages(
  this: BotGroupDatabaseConnection,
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
    .map((row) => messageRowFromDb(this.db, row))
}

export function getBotGroupMessage(
  this: BotGroupDatabaseConnection,
  id: string
): BotGroupMessage | null {
  const row = this.db
    .prepare('SELECT sequence, record FROM bot_group_messages WHERE id = ?')
    .get(id)
  return row ? messageRowFromDb(this.db, row) : null
}

export function getBotGroupRemoteAskMessage(
  this: BotGroupDatabaseConnection,
  requestId: string
): BotGroupMessage | null {
  const row = this.db
    .prepare('SELECT message_id FROM bot_group_remote_asks WHERE request_id = ?')
    .get(requestId)
  return row ? getBotGroupMessage.call(this, String(row.message_id)) : null
}

export function getBotGroupOperationMessage(
  this: BotGroupDatabaseConnection,
  operationId: string
): BotGroupMessage | null {
  const row = this.db
    .prepare('SELECT message_id FROM bot_group_operations WHERE operation_id = ?')
    .get(operationId)
  return row ? getBotGroupMessage.call(this, String(row.message_id)) : null
}

export function appendBotGroupMessage(
  this: BotGroupDatabaseConnection,
  message: Omit<BotGroupMessage, 'sequence'>,
  contexts = new Map<string, string>()
): BotGroupMessage {
  runBotGroupTransaction.call(this, () => {
    this.db
      .prepare('INSERT INTO bot_group_messages(id, group_id, record) VALUES (?, ?, ?)')
      .run(message.id, message.groupId, JSON.stringify(message))
    for (const { requestId } of message.remoteAsks ?? []) {
      this.db
        .prepare('INSERT OR IGNORE INTO bot_group_remote_asks(request_id, message_id) VALUES (?, ?)')
        .run(requestId, message.id)
    }
    for (const { operationId } of message.turns) {
      linkOperation(this.db, operationId, message.id)
      const context = contexts.get(operationId)
      if (context !== undefined) {
        this.db
          .prepare('INSERT INTO bot_group_pending(operation_id, group_id, context) VALUES (?, ?, ?)')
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
  this: BotGroupDatabaseConnection,
  { sequence: _sequence, ...message }: BotGroupMessage
): void {
  const turns = message.turns.map(({ workerDispatchIds: _workers, ...turn }) => turn)
  this.db
    .prepare('UPDATE bot_group_messages SET record = ? WHERE id = ? AND group_id = ?')
    .run(JSON.stringify({ ...message, turns }), message.id, message.groupId)
}

export function retargetBotGroupMessage(
  this: BotGroupDatabaseConnection,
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
    linkOperation(this.db, operationId, messageId)
  })
}

export function bindBotGroupWorker(
  this: BotGroupDatabaseConnection,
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
  this: BotGroupDatabaseConnection,
  dispatchId: string
): string | null {
  const row = this.db
    .prepare('SELECT operation_id FROM bot_group_worker_operations WHERE dispatch_id = ?')
    .get(dispatchId)
  return row ? String(row.operation_id) : null
}

export function listPendingBotGroupTurns(this: BotGroupDatabaseConnection): PendingGroupTurn[] {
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
  this: BotGroupDatabaseConnection,
  operationId: string
): string | null {
  const row = this.db
    .prepare('SELECT context FROM bot_group_pending WHERE operation_id = ?')
    .get(operationId)
  return row ? String(row.context) : null
}

export function markBotGroupOperationsDelivered(
  this: BotGroupDatabaseConnection,
  operationIds: readonly string[]
): void {
  const remove = this.db.prepare('DELETE FROM bot_group_pending WHERE operation_id = ?')
  for (const operationId of operationIds) {
    remove.run(operationId)
  }
}

export function findBotGroupMailLine(
  this: BotGroupDatabaseConnection,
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: m.* over messages returns its row shape.
  return this.db
    .prepare(
      `SELECT m.* FROM messages m
       JOIN peer_mail_messages p ON p.message_id = m.id
       JOIN peer_mail_conversations c ON c.conversation_id = p.conversation_id
       WHERE c.role = 'home' AND c.local_party = ? AND c.environment_id = ?
         AND m.to_handle = ? AND m.thread_id = ?
       ORDER BY m.sequence`
    )
    .all(address, environmentId, address, requestId) as MessageRow[]
}

export function listUnreadBotGroupRoomMail(
  this: OrchestrationDb,
  address: string
): UnreadBotGroupRoomMailRow[] {
  return this.db
    .prepare('SELECT id, thread_id FROM messages WHERE to_handle = ? AND read = 0')
    .all(address)
    .map((row) => ({
      id: String(row.id),
      thread_id: row.thread_id == null ? null : String(row.thread_id)
    }))
}

export function listBotGroupIdsWithUnreadRoomMail(this: OrchestrationDb): string[] {
  const unread = this.db.prepare('SELECT 1 FROM messages WHERE to_handle = ? AND read = 0 LIMIT 1')
  const groupIds: string[] = []
  for (const row of this.db.prepare('SELECT id FROM bot_groups').all()) {
    const groupId = String(row.id)
    if (unread.get(botGroupRoomMailAddress(groupId))) {
      groupIds.push(groupId)
    }
  }
  return groupIds
}

export type BotGroupStoreDbMethods = {
  ensureBotGroupTables: typeof ensureBotGroupTables
  listBotGroups: typeof listBotGroups
  listBotGroupListing: typeof listBotGroupListing
  setBotGroupSidebarOrder: typeof setBotGroupSidebarOrder
  setBotGroupLatest: typeof setBotGroupLatest
  listLegacyBotGroups: typeof listLegacyBotGroups
  getBotGroup: typeof getBotGroup
  botGroupExists: typeof botGroupExists
  putBotGroup: typeof putBotGroup
  runBotGroupTransaction: typeof runBotGroupTransaction
  deleteBotGroup: typeof deleteBotGroup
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

export function attachBotGroupStoreDb(ctor: { prototype: object }): void {
  Object.assign(ctor.prototype, {
    ensureBotGroupTables,
    listBotGroups,
    listBotGroupListing,
    setBotGroupSidebarOrder,
    setBotGroupLatest,
    listLegacyBotGroups,
    getBotGroup,
    botGroupExists,
    putBotGroup,
    runBotGroupTransaction,
    deleteBotGroup,
    listBotGroupMessages,
    listBotGroupRoomMessages,
    getBotGroupMessage,
    getBotGroupRemoteAskMessage,
    getBotGroupOperationMessage,
    appendBotGroupMessage,
    updateBotGroupMessage,
    retargetBotGroupMessage,
    bindBotGroupWorker,
    getBotGroupWorkerOperation,
    listPendingBotGroupTurns,
    getBotGroupPendingContext,
    markBotGroupOperationsDelivered,
    findBotGroupMailLine,
    listBotGroupRemoteAnswerMessages,
    listUnreadBotGroupRoomMail,
    listBotGroupIdsWithUnreadRoomMail
  })
}

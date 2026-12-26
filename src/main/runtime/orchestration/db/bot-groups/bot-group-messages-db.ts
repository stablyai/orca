import type Database from '../../../../sqlite/sync-database'
import { BotGroupMessageSchema } from '../../../../../shared/bots/groups/bot-group-schema'
import { lazyZodSchema } from '../../../../../shared/schema/lazy-zod-schema'
import type { BotGroupMessage, BotGroupTurn } from '../../../../../shared/bots/groups/bot-group'

const MessageRecordSchema = lazyZodSchema(() => BotGroupMessageSchema.omit({ sequence: true }))
export type PendingGroupTurn = { message: BotGroupMessage; turn: BotGroupTurn }

export function runBotGroupTransaction(db: Database.Database, work: () => void): void {
  db.exec('SAVEPOINT bot_group_write')
  try {
    work()
    db.exec('RELEASE bot_group_write')
  } catch (error) {
    db.exec('ROLLBACK TO bot_group_write')
    db.exec('RELEASE bot_group_write')
    throw error
  }
}

export class BotGroupMessageStore {
  constructor(private readonly db: Database.Database) {}

  private messageRowFromDb(row: Record<string, unknown>): BotGroupMessage {
    const message = MessageRecordSchema.parse(JSON.parse(String(row.record)))
    const workers = this.db.prepare(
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

  private linkOperation(operationId: string, messageId: string): void {
    this.db
      .prepare('INSERT INTO bot_group_operations(operation_id, message_id) VALUES (?, ?)')
      .run(operationId, messageId)
  }

  listBotGroupMessages(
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
      .map((row) => this.messageRowFromDb(row))
  }

  listBotGroupRoomMessages(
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
      .map((row) => this.messageRowFromDb(row))
  }

  getBotGroupMessage(id: string): BotGroupMessage | null {
    const row = this.db
      .prepare('SELECT sequence, group_id, record FROM bot_group_messages WHERE id = ?')
      .get(id)
    const message = row && this.messageRowFromDb(row)
    return message?.id === id && message.groupId === row?.group_id ? message : null
  }

  getBotGroupRemoteAskMessage(requestId: string): BotGroupMessage | null {
    const row = this.db
      .prepare('SELECT message_id FROM bot_group_remote_asks WHERE request_id = ?')
      .get(requestId)
    return row ? this.getBotGroupMessage(String(row.message_id)) : null
  }

  getBotGroupOperationMessage(operationId: string): BotGroupMessage | null {
    const row = this.db
      .prepare('SELECT message_id FROM bot_group_operations WHERE operation_id = ?')
      .get(operationId)
    return row ? this.getBotGroupMessage(String(row.message_id)) : null
  }

  appendBotGroupMessage(
    message: Omit<BotGroupMessage, 'sequence'>,
    contexts = new Map<string, string>()
  ): BotGroupMessage {
    runBotGroupTransaction(this.db, () => {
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
        this.linkOperation(operationId, message.id)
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
    const stored = this.getBotGroupMessage(message.id)
    if (!stored) {
      throw new Error('The group message was not stored.')
    }
    return stored
  }

  releaseBotGroupMessage({
    id,
    groupId,
    threadId = '',
    turns
  }: Omit<BotGroupMessage, 'sequence'>): void {
    // An answer an earlier release placed after this line goes after the one before it.
    this.db
      .prepare(`WITH line(sequence) AS (SELECT sequence FROM bot_group_messages WHERE id = ?)
        UPDATE bot_group_posted_replies SET after_sequence = coalesce((
          SELECT max(m.sequence) FROM bot_group_messages m, line WHERE m.sequence < line.sequence
            AND m.group_id = ? AND coalesce(json_extract(m.record, '$.threadId'), '') = ?), after_sequence)
        WHERE group_id = ? AND thread_id = ? AND after_sequence = (SELECT sequence FROM line)`)
      .run(id, groupId, threadId, groupId, threadId)
    this.db.prepare('DELETE FROM bot_group_messages WHERE id = ?').run(id)
    for (const { operationId } of turns) {
      this.db.prepare('DELETE FROM bot_group_operations WHERE operation_id = ?').run(operationId)
    }
  }

  updateBotGroupMessage({ sequence: _sequence, ...message }: BotGroupMessage): void {
    const turns = message.turns.map(({ workerDispatchIds: _workers, ...turn }) => turn)
    this.db
      .prepare('UPDATE bot_group_messages SET record = ? WHERE id = ? AND group_id = ?')
      .run(JSON.stringify({ ...message, turns }), message.id, message.groupId)
  }

  retargetBotGroupMessage(messageId: string, operationId: string): void {
    const message = this.getBotGroupMessage(messageId)
    if (!message?.turns[0]) {
      return
    }
    runBotGroupTransaction(this.db, () => {
      const { error: _error, failure: _failure, ...turn } = message.turns[0]
      this.updateBotGroupMessage({ ...message, turns: [{ ...turn, operationId }] })
      this.linkOperation(operationId, messageId)
    })
  }

  bindBotGroupWorker(dispatchId: string, operationId: string): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO bot_group_worker_operations(dispatch_id, operation_id) VALUES (?, ?)'
      )
      .run(dispatchId, operationId)
  }

  getBotGroupWorkerOperation(dispatchId: string): string | null {
    const row = this.db
      .prepare('SELECT operation_id FROM bot_group_worker_operations WHERE dispatch_id = ?')
      .get(dispatchId)
    return row ? String(row.operation_id) : null
  }

  listPendingBotGroupTurns(): PendingGroupTurn[] {
    return this.db
      .prepare('SELECT operation_id FROM bot_group_pending')
      .all()
      .flatMap((row) => {
        const message = this.getBotGroupOperationMessage(String(row.operation_id))
        const turn = message?.turns.find((turn) => turn.operationId === row.operation_id)
        return message && turn ? [{ message, turn }] : []
      })
  }

  getBotGroupPendingContext(operationId: string): string | null {
    const row = this.db
      .prepare('SELECT context FROM bot_group_pending WHERE operation_id = ?')
      .get(operationId)
    return row ? String(row.context) : null
  }

  markBotGroupOperationsDelivered(operationIds: readonly string[]): void {
    const remove = this.db.prepare('DELETE FROM bot_group_pending WHERE operation_id = ?')
    for (const operationId of operationIds) {
      remove.run(operationId)
    }
  }

  findBotGroupMailLine(sessionId: string, mailId: string): BotGroupMessage | null {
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
    return id ? this.getBotGroupMessage(id) : null
  }
}

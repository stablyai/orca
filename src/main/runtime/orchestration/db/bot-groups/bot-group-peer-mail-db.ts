import type Database from '../../../../sqlite/sync-database'
import {
  botGroupOfRoomMailAddress,
  botGroupRoomMailAddress
} from '../../../../../shared/bots/groups/bot-group-room-mail'
import type { MessageRow } from '../orchestration-records'
import { MESSAGE_COLUMN_LIST } from '../row-column-lists'

const ALIASED_MESSAGE_COLUMNS = MESSAGE_COLUMN_LIST.split(', ')
  .map((column) => `m.${column}`)
  .join(', ')

export type UnreadBotGroupRoomMailRow = { id: string; thread_id: string | null }

export function hasBotGroupTable(db: Database.Database): boolean {
  return !!db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_groups'")
    .get()
}

export class BotGroupMailStore {
  constructor(private readonly db: Database.Database) {}

  bindBotGroupPeerMail(messageId: string, operationId: string): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO bot_group_peer_mail_operations(message_id, operation_id) VALUES (?, ?)'
      )
      .run(messageId, operationId)
  }

  getBotGroupPeerMailOperation(messageId: string): string | null {
    const row = this.db
      .prepare('SELECT operation_id FROM bot_group_peer_mail_operations WHERE message_id = ?')
      .get(messageId)
    return row ? String(row.operation_id) : null
  }

  noteBotGroupWokenMail(operationId: string, groupId: string, botId: string): void {
    this.db
      .prepare(
        'INSERT OR IGNORE INTO bot_group_woken_mail(operation_id, bot_id, group_id) VALUES (?, ?, ?)'
      )
      .run(operationId, botId, groupId)
  }

  listBotGroupWokenMail(operationId: string): string[] {
    return this.db
      .prepare('SELECT bot_id FROM bot_group_woken_mail WHERE operation_id = ?')
      .all(operationId)
      .map((row) => String(row.bot_id))
  }

  listBotGroupRemoteAnswerMessages(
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

  listUnreadBotGroupRoomMail(address: string): UnreadBotGroupRoomMailRow[] {
    // Preserve node:sqlite's returned rows so unread backlog processing does not copy every row.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: query projects exactly the narrow row shape.
    return this.db
      .prepare('SELECT id, thread_id FROM messages WHERE to_handle = ? AND read = 0')
      .all(address) as UnreadBotGroupRoomMailRow[]
  }

  listBotGroupIdsWithUnreadRoomMail(): string[] {
    // Seek past each address's history in idx_inbox, including mail for rooms since deleted.
    const next = this.db.prepare('SELECT min(to_handle) AS addr FROM messages WHERE to_handle > ?')
    const unread = this.db.prepare(
      'SELECT 1 FROM messages WHERE to_handle = ? AND read = 0 LIMIT 1'
    )
    const groupIds: string[] = []
    let address = botGroupRoomMailAddress('')
    for (;;) {
      address = String(next.get(address)?.addr ?? '')
      const id = botGroupOfRoomMailAddress(address)
      if (!id) {
        return groupIds
      }
      if (unread.get(address)) {
        groupIds.push(id)
      }
    }
  }
}

/** A receipt-only database may have no group tables. Legacy rooms still need recovery. */
export function botGroupStorageState(db: Database.Database): 'absent' | 'empty' | 'populated' {
  if (!hasBotGroupTable(db)) {
    return 'absent'
  }
  return db.prepare('SELECT 1 FROM bot_groups LIMIT 1').get() ? 'populated' : 'empty'
}

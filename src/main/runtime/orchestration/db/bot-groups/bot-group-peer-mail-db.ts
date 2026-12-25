import { botGroupRoomMailAddress } from '../../../../../shared/bots/groups/bot-group-room-mail'
import type { OrchestrationDb, OrchestrationDbConnection } from '../orchestration-db'

export function bindBotGroupPeerMail(
  this: OrchestrationDbConnection,
  messageId: string,
  operationId: string
): void {
  this.db
    .prepare(
      'INSERT OR IGNORE INTO bot_group_peer_mail_operations(message_id, operation_id) VALUES (?, ?)'
    )
    .run(messageId, operationId)
}

export function getBotGroupPeerMailOperation(
  this: OrchestrationDbConnection,
  messageId: string
): string | null {
  const row = this.db
    .prepare('SELECT operation_id FROM bot_group_peer_mail_operations WHERE message_id = ?')
    .get(messageId)
  return row ? String(row.operation_id) : null
}

function hasBotGroupTable(db: OrchestrationDbConnection): boolean {
  return !!db.db
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'bot_groups'")
    .get()
}

/** A receipt-only database may have no group tables. Legacy rooms still need recovery. */
function botGroupStorageState(this: OrchestrationDbConnection): 'absent' | 'empty' | 'populated' {
  if (!hasBotGroupTable(this)) {
    return 'absent'
  }
  return this.db.prepare('SELECT 1 FROM bot_groups LIMIT 1').get() ? 'populated' : 'empty'
}

/** Without a room there is no post left to receive a late answer. */
function retireDeletedBotGroupMail(this: OrchestrationDb, groupId: string): boolean {
  if (!hasBotGroupTable(this) || this.botGroupExists(groupId)) {
    return false
  }
  const rows = this.listUnreadBotGroupRoomMail(botGroupRoomMailAddress(groupId))
  this.markAsRead(
    rows.map((row) => row.id),
    { kind: 'orca' }
  )
  return true
}

export const botGroupMailDbMethods = {
  bindBotGroupPeerMail,
  getBotGroupPeerMailOperation,
  botGroupStorageState,
  retireDeletedBotGroupMail
}

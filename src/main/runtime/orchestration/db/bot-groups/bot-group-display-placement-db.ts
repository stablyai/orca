import type { BotGroupDisplayPlacement } from '../../../../../shared/bots/bot-group-display-placement'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type { BotGroupRoutingRecord } from './bot-group-routing-record'

export function setBotGroupDisplayPlacement(
  this: OrchestrationDbConnection,
  messageId: string,
  groupId: string,
  placement: BotGroupDisplayPlacement
): void {
  setBotGroupMessageField(this, messageId, groupId, '$.displayPlacement', placement)
}

export function setBotGroupRoutingRecord(
  conn: OrchestrationDbConnection,
  messageId: string,
  groupId: string,
  routing: BotGroupRoutingRecord
): void {
  setBotGroupMessageField(conn, messageId, groupId, '$.routing', routing)
}

function setBotGroupMessageField(
  { db }: OrchestrationDbConnection,
  messageId: string,
  groupId: string,
  path: '$.displayPlacement' | '$.routing',
  value: BotGroupDisplayPlacement | BotGroupRoutingRecord
): void {
  db.prepare(
    'UPDATE bot_group_messages SET record = json_set(record, ?, json(?)) WHERE id = ? AND group_id = ?'
  ).run(path, JSON.stringify(value), messageId, groupId)
}

import type { BotGroupDisplayPlacement } from '../../../../../shared/bots/bot-group-display-placement'
import type { BotGroupMessage } from '../../../../../shared/bots/bot-group-schema'
import type { OrchestrationDbConnection } from '../orchestration-db'
import type { BotGroupRoutingRecord } from './bot-group-routing-record'
import { runBotGroupTransaction } from './bot-group-transaction-db'

export function setBotGroupDisplayPlacement(
  this: OrchestrationDbConnection,
  messageId: string,
  groupId: string,
  placement: BotGroupDisplayPlacement
): void {
  runBotGroupTransaction.call(this, () => {
    setBotGroupMessageField(this, messageId, groupId, '$.displayPlacement', placement)
    advanceBotGroupPlacementRevision(this, groupId)
  })
}

export function advanceBotGroupPlacementRevision(
  { db }: OrchestrationDbConnection,
  groupId: string
): void {
  db.prepare(
    `UPDATE bot_groups SET record = json_set(record, '$.placementRevision',
      coalesce(json_extract(record, '$.placementRevision'), 0) + 1) WHERE id = ?`
  ).run(groupId)
}

export function moveBotGroupTurnAttachments(
  { db }: OrchestrationDbConnection,
  parent: Pick<BotGroupMessage, 'groupId' | 'threadId' | 'id'>,
  from: string,
  to: string
): void {
  db.prepare(
    `UPDATE bot_group_messages SET record = json_set(record, '$.displayPlacement.operationId', ?)
      WHERE group_id = ? AND coalesce(json_extract(record, '$.threadId'), '') = ?
        AND json_extract(record, '$.displayPlacement.kind') = 'attach'
        AND json_extract(record, '$.displayPlacement.messageId') = ?
        AND json_extract(record, '$.displayPlacement.operationId') = ?`
  ).run(to, parent.groupId, parent.threadId ?? '', parent.id, from)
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

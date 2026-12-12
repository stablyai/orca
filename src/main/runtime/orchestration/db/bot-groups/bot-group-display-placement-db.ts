import type { BotGroupDisplayPlacement } from '../../../../../shared/bots/bot-group-display-placement'
import type { BotGroupMessage } from '../../../../../shared/bots/bot-group-schema'
import type { OrchestrationDbConnection } from '../orchestration-db'
import { runBotGroupTransaction } from './bot-group-transaction-db'

export function setBotGroupDisplayPlacement(
  this: OrchestrationDbConnection,
  messageId: string,
  groupId: string,
  placement: BotGroupDisplayPlacement
): void {
  runBotGroupTransaction.call(this, () => {
    this.db
      .prepare(
        "UPDATE bot_group_messages SET record = json_set(record, '$.displayPlacement', json(?)) WHERE id = ? AND group_id = ?"
      )
      .run(JSON.stringify(placement), messageId, groupId)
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

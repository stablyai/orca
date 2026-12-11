import type { BotGroupDisplayPlacement } from '../../../../../shared/bots/bot-group-display-placement'
import type { OrchestrationDbConnection } from '../orchestration-db'

export function setBotGroupDisplayPlacement(
  this: OrchestrationDbConnection,
  messageId: string,
  groupId: string,
  placement: BotGroupDisplayPlacement
): void {
  this.db
    .prepare(
      "UPDATE bot_group_messages SET record = json_set(record, '$.displayPlacement', json(?)) WHERE id = ? AND group_id = ?"
    )
    .run(JSON.stringify(placement), messageId, groupId)
}

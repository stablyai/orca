import type { BotGroupMessage } from '../../../../../shared/bots/bot-group'
import type { OrchestrationDbConnection } from '../orchestration-db'
import {
  getBotGroupMessage,
  getBotGroupOperationMessage,
  listBotGroupMessages,
  listBotGroupRoomMessages,
  reserveBotGroupDeliveries,
  updateBotGroupMessage
} from './bot-group-messages-db'
import { setBotGroupRoutingRecord } from './bot-group-display-placement-db'
import { listBotGroups } from './bot-group-store-db'
import type { BotGroupRoutingReceipt } from './bot-group-routing-record'

export type { BotGroupRoutingPlan, BotGroupRoutingReceipt } from './bot-group-routing-record'

/** Receipts use the message's own SQLite row and operation index, without a second write channel. */
export class BotGroupRoutingStore {
  constructor(private readonly db: OrchestrationDbConnection) {}

  get(id: string) {
    return getBotGroupMessage.call(this.db, id, true)?.routing
  }

  messageId(operationId: string): string | undefined {
    return getBotGroupOperationMessage.call(this.db, `route:${operationId}`)?.id
  }

  unsettled(groupId?: string): string[] {
    const ids = groupId === undefined ? listBotGroups.call(this.db).map(({ id }) => id) : [groupId]
    return ids.flatMap((id) =>
      listBotGroupMessages
        .call(this.db, id, Number.MAX_SAFE_INTEGER, undefined, true)
        .map((message) => message.id)
    )
  }

  olderTopics(
    { groupId, threadId }: Pick<BotGroupMessage, 'groupId' | 'threadId'>,
    beforeSequence: number,
    search: { needles: readonly string[]; fromSequence: number }
  ): BotGroupMessage[] {
    return listBotGroupRoomMessages
      .call(this.db, groupId, threadId, 80, beforeSequence, search)
      .toReversed()
  }

  set(id: string, receipt: BotGroupRoutingReceipt): void {
    const message = getBotGroupMessage.call(this.db, id, true)
    if (message?.routing) {
      setBotGroupRoutingRecord(this.db, id, message.groupId, { ...message.routing, receipt })
    }
  }

  reserve(message: BotGroupMessage, contexts: ReadonlyMap<string, string>): void {
    updateBotGroupMessage.call(this.db, message)
    reserveBotGroupDeliveries(this.db, message, contexts)
  }
}

import type { BotGroupMessage, BotGroupTurn } from '../../shared/bots/bot-group'
import { botGroupReportId } from '../../shared/bots/bot-group-report'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { planBotGroupRoute, routeBotGroupMessage } from './bot-group-routing'
import { routingRecipients } from './bot-group-router-decision'
import { addressedBotGroupReportRecipients } from './bot-group-report-recipients'
import type { BotGroupRuntime } from './bot-group-runtime'

export function isBotGroupReportSource(message: BotGroupMessage): boolean {
  return (
    (message.automationRun !== undefined ||
      message.fromItems === true ||
      message.fromReports === true) &&
    message.rootRequestId === undefined &&
    message.requester === undefined &&
    message.answeredBy === undefined
  )
}

export async function publishBotGroupReport(
  groups: BotGroupRuntime,
  source: BotGroupMessage,
  turn: BotGroupTurn,
  reply: { text: string; full?: string },
  at: number,
  isCurrent: () => boolean
): Promise<void> {
  const id = botGroupReportId(turn.operationId)
  const { groupId, threadId } = source
  const room = groups.store.room(groupId, threadId)
  const addressedRecipientIds =
    reply.full && room.autoRouting?.recipientSelection
      ? await addressedBotGroupReportRecipients(
          turn.botId,
          reply.full,
          routingRecipients(groups, room, Infinity)
        )
      : []
  await runKeyedSerializedOperation(groups.queues, source.groupId, async () => {
    if (!isCurrent() || groups.store.message(id)) {
      return
    }
    const stored = groups.store.operationMessage(turn.operationId)
    if (stored?.id !== source.id || !isBotGroupReportSource(stored)) {
      return
    }
    const room = groups.store.room(groupId, threadId)
    const { plan } = planBotGroupRoute(groups, room, {
      explicitPlacement: false,
      addressed: false,
      ids: []
    })
    if (!plan) {
      return
    }
    groups.store.append({
      id,
      groupId,
      threadId,
      author: { kind: 'bot', id: turn.botId, name: turn.botName },
      text: reply.text,
      createdAt: at,
      rootRequestId: source.rootRequestId,
      rootSequence: source.rootSequence ?? source.sequence,
      reportOperationId: turn.operationId,
      turns: [],
      routing: {
        operationId: mintAgentSessionOperationId(Date.now()),
        receipt: { stage: 'pending', plan: { ...plan, addressedRecipientIds } }
      }
    })
    groups.changed(groupId)
  })
  const receipt = isCurrent() ? groups.routing.get(id)?.receipt : undefined
  if (receipt && receipt.stage !== 'done') {
    routeBotGroupMessage(groups, id)
  }
}

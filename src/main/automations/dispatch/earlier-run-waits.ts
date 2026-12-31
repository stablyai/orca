import type { Automation } from '#shared/automations/automation-definition'
import { botHome } from '#shared/bots/chats/bot-home-of'
import { queuePauseHolding } from '../../native-chat/agent-session-journal/queued-messages/queued-message-pause'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { Store } from '../../persistence/loading-store/store'
import { resolveLineageRunningSession } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { automationRunOperationId } from '../launch/automation-run-operation'
import { resolveChatAutomationRun } from '../observation/automation-chat-run-observation'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'

/** Whether the last scheduled run in this automation's chat still waits there for a card or a turn, or
 *  its own turn stopped at a usage limit not yet reset. Never for a queue a failed turn or Stop holds:
 *  only the next run gets that going. A chat that can't be read counts as not waiting. */
export async function earlierRunWaitsInChat(
  store: Pick<Store, 'listAutomationRuns'>,
  { id, bot, once }: Automation,
  target: AutomationRunTargetResult
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (!host || once || bot?.runsIn !== 'chat') {
    return false
  }
  try {
    const chat =
      bot.chat?.sessionId ??
      ('bot' in target && botHome(target.bot, bot.home ? { accountId: bot.home } : 'owner'))
    const goesTo =
      chat && resolveLineageRunningSession({ getRecord: host.deps.store.getConversation }, chat)
    if (!goesTo || goesTo.kind !== 'here') {
      return false
    }
    const { sessionId } = goesTo
    const last = store
      .listAutomationRuns(id)
      .find((run) => run.trigger === 'scheduled' && run.chatSessionId === sessionId)
    if (!last || last.status === 'completed') {
      return false
    }
    const messageId = automationRunOperationId(last, 'run-message')
    const { queuedMessages } = (await host.conversation(sessionId)).journal
    const card = await queuedMessages.get(messageId)
    if (card?.state === 'waiting') {
      return card.holdReason === null && !queuePauseHolding(await queuedMessages.pauses(), card)
    }
    const limit = await host.readUsageLimitContinue(sessionId)
    if (!limit || (limit.switchResetAt ?? limit.continueAt ?? limit.resetsAt) <= Date.now()) {
      return false
    }
    const sentAs = card?.consumedAs ?? messageId
    const rows = await host.reads.automationRun(sessionId, messageId, [sentAs])
    return resolveChatAutomationRun(rows, sentAs, '').turnItem?.itemId === limit.turnItemId
  } catch {
    return false
  }
}

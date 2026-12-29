import type { Automation } from '#shared/automations/automation-definition'
import { botHome } from '#shared/bots/chats/bot-home-of'
import { nativeChatUsageLimitOfRow } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { queuePauseHolding } from '../../native-chat/agent-session-journal/queued-messages/queued-message-pause'
import { observeStructuredSend } from '../../native-chat/agent-session-wire/delivery/structured-agent-session-send-observation'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { Store } from '../../persistence/loading-store/store'
import { resolveLineageRunningSession } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { automationRunOperationId } from '../launch/automation-run-operation'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'

/** Whether the last scheduled run still waits in this automation's chat for a card, a turn or a limit's
 *  reset. Never for a queue a failed turn or Stop holds: only the next run gets that going. */
export async function earlierRunWaitsInChat(
  store: Pick<Store, 'listAutomationRuns'>,
  { id, bot, once }: Automation,
  target: AutomationRunTargetResult
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  const last = store
    .listAutomationRuns(id)
    .find((run) => run.trigger === 'scheduled' && run.chatSessionId)
  const sessionId = last?.chatSessionId
  if (!host || !sessionId || last.status === 'completed' || once || bot?.runsIn !== 'chat') {
    return false
  }
  const chat =
    bot.chat?.sessionId ??
    ('bot' in target && botHome(target.bot, bot.home ? { accountId: bot.home } : 'owner'))
  const records = { getRecord: host.deps.store.getConversation }
  const goesTo = chat && resolveLineageRunningSession(records, chat)
  if (!goesTo || goesTo.kind !== 'here' || !goesTo.lineage.includes(sessionId)) {
    return false
  }
  const send = { sessionId, clientMessageId: automationRunOperationId(last, 'run-message') }
  const window = { throughAnchoredTurns: true, withoutTurnAhead: true, turnShape: true }
  const sent = await observeStructuredSend(host, send, window).catch(() => null)
  const limit = await host.readUsageLimitContinue(sessionId)
  const now = Date.now()
  const limited = !!limit && (limit.switchResetAt ?? limit.continueAt ?? limit.resetsAt) > now
  if (!sent?.card) {
    const resets = sent?.journal.items.map((item) => nativeChatUsageLimitOfRow(item)?.resetsAt ?? 0)
    // The same limit can hold past its first reset; an older one says nothing about today's.
    return limited && !!resets?.some((at) => at > now || at === limit.resetsAt)
  }
  const { journal } = await host.conversation(sessionId)
  return (
    sent.card.state === 'waiting' &&
    sent.card.holdReason === null &&
    (limited || !queuePauseHolding(await journal.queuedMessages.pauses(), sent.card))
  )
}

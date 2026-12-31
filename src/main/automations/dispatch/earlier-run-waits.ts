import {
  isUsageLimitChatOpen,
  usageLimitAsleep
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-disposition'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { botHome } from '#shared/bots/chats/bot-home-of'
import {
  failureHoldsMail,
  queuePauseHolding
} from '../../native-chat/agent-session-journal/queued-messages/queued-message-pause'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { Store } from '../../persistence/loading-store/store'
import { resolveLineageRunningSession } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { automationRunOperationId } from '../launch/automation-run-operation'
import { resolveChatAutomationRun } from '../observation/automation-chat-run-observation'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'

/** Whether this open run stopped at a usage limit that Orca will continue. */
async function runWaitsAtLimit(run: Pick<AutomationRun, 'chatSessionId'>): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (!host || !run.chatSessionId) {
    return false
  }
  const cut = await (await host.journalReads(run.chatSessionId)).usageLimitCut()
  return (
    cut !== null &&
    (await host.usageLimitContinue.disposition(run.chatSessionId, cut.turnItemId)) === 'pending'
  )
}

/** Whether a later event needs its own run: this one waits at a limit, or in a closed chat. */
export async function eventNeedsOwnRun(open: AutomationRun): Promise<boolean> {
  if (await runWaitsAtLimit(open)) {
    return true
  }
  const host = getStructuredAgentSessionHost()
  const chat = open.chatSessionId
  if (!host || !chat) {
    return false
  }
  const { queuedMessages } = (await host.conversation(chat)).journal
  const ids = (['run-message', 'reuse-send'] as const).map((sentAs) =>
    automationRunOperationId(open, sentAs)
  )
  const cards = await Promise.all(ids.map((id) => queuedMessages.get(id)))
  const closed = !isUsageLimitChatOpen(host.deps.store, chat)
  const pauses = await queuedMessages.pauses()
  return cards.some(
    (card) =>
      card?.state === 'waiting' && (closed || queuePauseHolding(pauses, card)?.usageLimit === true)
  )
}

/** Whether the last scheduled run still waits at a usage limit, or in its chat for a card or a
 *  turn. Never for a queue a failed turn or Stop holds: only the next run gets that going. A chat
 *  that can't be read counts as not waiting. */
export async function earlierRunWaitsInChat(
  store: Pick<Store, 'listAutomationRuns'>,
  { id, bot, once }: Automation,
  target: AutomationRunTargetResult
): Promise<boolean> {
  const host = getStructuredAgentSessionHost()
  if (!host || once) {
    return false
  }
  try {
    if (bot?.runsIn !== 'chat') {
      const open = store
        .listAutomationRuns(id)
        .find((run) => run.trigger === 'scheduled' && run.chatSessionId !== null)
      return open?.status === 'dispatched' && (await runWaitsAtLimit(open))
    }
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
      const { store, usageLimitAutoContinue: auto } = host.deps
      const pauses = (await queuedMessages.pauses()).filter(
        (pause) =>
          !isUsageLimitChatOpen(store, sessionId) ||
          usageLimitAsleep(auto, store.getRecord(sessionId)) ||
          (!failureHoldsMail(pause) && !(pause.released && !pause.eventsRun))
      )
      return card.holdReason === null && !queuePauseHolding(pauses, card)
    }
    const sentAs = card?.consumedAs ?? messageId
    const rows = await host.reads.automationRun(sessionId, messageId, [sentAs])
    const turnId = resolveChatAutomationRun(rows, sentAs, '').turnItem?.itemId
    if (!turnId) {
      return false
    }
    if (
      last.status === 'dispatched' &&
      (await host.usageLimitContinue.disposition(sessionId, turnId)) === 'pending'
    ) {
      return true
    }
    const limit = await host.readUsageLimitContinue(sessionId)
    return Boolean(
      limit &&
      (limit.switchResetAt ?? limit.continueAt ?? limit.resetsAt) > Date.now() &&
      turnId === limit.turnItemId
    )
  } catch {
    return false
  }
}

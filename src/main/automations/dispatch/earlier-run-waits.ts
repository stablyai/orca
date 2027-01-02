import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { botHome } from '#shared/bots/chats/bot-home-of'
import { queuePauseHolding } from '../../native-chat/agent-session-journal/queued-messages/queued-message-pause'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  readUsageLimitCandidateSessions,
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT
} from '../../native-chat/agent-session-wire/recovery/structured-agent-session-usage-limit-chain'
import type { Store } from '../../persistence/loading-store/store'
import { resolveLineageRunningSession } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { automationRunOperationId } from '../launch/automation-run-operation'
import { resolveChatAutomationRun } from '../observation/automation-chat-run-observation'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'

type ChatHost = NonNullable<ReturnType<typeof getStructuredAgentSessionHost>>

/** The turn a chat stopped at for a usage limit Orca will continue: the cut the 10 second pass reads
 *  (also behind an account that signed out), judged as the run's own follower judges it. */
async function turnWaitingAtLimit(chat: string): Promise<string | null> {
  const host = getStructuredAgentSessionHost()
  if (!host) {
    throw new Error('Chat session unavailable')
  }
  const cut = await (await host.journalReads(chat)).usageLimitSweepCut()
  const waits = cut && (await host.usageLimitContinue.disposition(chat, cut.turnItemId))
  return waits === 'pending' ? cut!.turnItemId : null
}

/** Whether this open run waits for usage. Throws when its chat can't be read. */
export async function runWaitsAtLimit(run: Pick<AutomationRun, 'chatSessionId'>): Promise<boolean> {
  return run.chatSessionId !== null && (await turnWaitingAtLimit(run.chatSessionId)) !== null
}

/** Whether a shared chat's limit wait is one of these runs' own, back through its continues. */
async function chatWaitsForRun(host: ChatHost, chat: string, open: AutomationRun[]) {
  // Reading would load a chat that may be asleep.
  if (!open.length) {
    return false
  }
  const reads = await host.journalReads(chat)
  let turn = await turnWaitingAtLimit(chat)
  for (let hop = 0; turn && hop <= USAGE_LIMIT_CONTINUE_CHAIN_LIMIT; hop++) {
    const { opener, messages } = await reads.turnAttribution(turn, Number.MAX_SAFE_INTEGER)
    const sentBy = messages?.map(({ body }) => body.kind === 'message' && body.automationRun?.runId)
    if (open.some((run) => sentBy?.includes(run.id))) {
      return true
    }
    turn = (opener && (await reads.acceptedSendOfRow(opener.itemId))?.continuesTurnItemId) ?? null
  }
  return false
}

/** Whether an open scheduled run waits at a usage limit, or the last one in its chat for a card or a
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
    const runs = store.listAutomationRuns(id).filter((run) => run.trigger === 'scheduled')
    const open = runs.filter((run) => run.status === 'dispatched' && run.chatSessionId !== null)
    if (bot?.runsIn !== 'chat') {
      const chats = [...new Set(open.map((run) => run.chatSessionId!))]
      const limited = readUsageLimitCandidateSessions(host.deps.journalDatabase, chats)
      for (const chat of (await limited.catch(() => null)) ?? chats) {
        if (await turnWaitingAtLimit(chat).catch(() => null)) {
          return true
        }
      }
      return false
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
    const openHere = open.filter((run) => run.chatSessionId === sessionId)
    // A failed limit read must not skip the waiting-card check below.
    if (await chatWaitsForRun(host, sessionId, openHere).catch(() => false)) {
      return true
    }
    const last = runs.find((run) => run.chatSessionId === sessionId)
    if (!last || last.status === 'completed') {
      return false
    }
    const messageId = automationRunOperationId(last, 'run-message')
    const { queuedMessages } = (await host.conversation(sessionId)).journal
    const card = await queuedMessages.get(messageId)
    if (card?.state === 'waiting') {
      return card.holdReason === null && !queuePauseHolding(await queuedMessages.pauses(), card)
    }
    const sentAs = card?.consumedAs ?? messageId
    const rows = await host.reads.automationRun(sessionId, messageId, [sentAs])
    const turn = resolveChatAutomationRun(rows, sentAs, '').turnItem
    const cleared = await (await host.journalReads(sessionId)).contextFloor()
    if (!turn || turn.sequence <= (cleared?.sequence ?? 0)) {
      return false
    }
    // A prompt that joined another message's turn as its start is not among that turn's messages.
    const owed = host.usageLimitContinue.disposition
    if (
      last.status === 'dispatched' &&
      (await owed(sessionId, turn.itemId).catch(() => null)) === 'pending'
    ) {
      return true
    }
    const limit = await host.readUsageLimitContinue(sessionId)
    return Boolean(
      limit &&
      (limit.switchResetAt ?? limit.continueAt ?? limit.resetsAt) > Date.now() &&
      turn.itemId === limit.turnItemId
    )
  } catch {
    return false
  }
}

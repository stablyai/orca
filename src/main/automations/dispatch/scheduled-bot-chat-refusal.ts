import type { Automation } from '#shared/automations/automation-definition'
import {
  automationRunFailure,
  type AutomationRunFailure
} from '#shared/automations/history/automation-run-failure-copy'
import { botHome } from '#shared/bots/chats/bot-home-of'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  conversationRecordReader,
  resolveLineageRunningSession
} from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { sessionTabClosedCheck } from '../../runtime/orchestration/mailbox/routing/structured-session-mail-address'
import type { AutomationRunTargetResult } from '../ownership/run-target-resolution'

/** Skip this slot so the next one gets a fresh precheck when the chat can take work again. */
export function scheduledBotChatRefusal(
  automation: Automation,
  target: AutomationRunTargetResult,
  now: number
): AutomationRunFailure | null {
  const run = automation.bot
  if (automation.once || !run || !target.ok || !('bot' in target) || target.runsIn !== 'chat') {
    return null
  }
  const host = getStructuredAgentSessionHost()
  if (!host?.deps?.store || isBotGroupMemberSession(run.chat?.sessionId)) {
    return null
  }
  const store = conversationRecordReader(host.deps.store)
  const running = (id: string) => {
    const live = resolveLineageRunningSession(store, id)
    return live.kind === 'here' && live.record.location.workspaceId === target.workspaceId
      ? live.sessionId
      : null
  }
  let sessionId = run.chat && running(run.chat.sessionId)
  if (
    !run.chat ||
    (run.chat.homeIfGone && (!sessionId || sessionTabClosedCheck(store)(sessionId)))
  ) {
    const home = botHome(target.bot, run.home ? { accountId: run.home } : 'owner')
    sessionId = home && running(home)
  }
  if (!sessionId) {
    return null
  }
  const summary = host.readStatusSummary?.(sessionId)
  if (summary?.status === 'attention') {
    return automationRunFailure('botChatWaitingForInput')
  }
  const limit = summary?.usageLimitContinue
  if (limit && (limit.switchResetAt ?? limit.continueAt ?? limit.resetsAt) > now) {
    return automationRunFailure('botChatUsageLimit')
  }
  return null
}

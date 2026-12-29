import type { Automation } from '#shared/automations/automation-definition'
import {
  automationRunFailure,
  type AutomationRunFailure
} from '#shared/automations/history/automation-run-failure-copy'
import { botHome } from '#shared/bots/chats/bot-home-of'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { resolveLineageRunningSession } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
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
  const id =
    run.chat?.sessionId ?? botHome(target.bot, run.home ? { accountId: run.home } : 'owner')
  const host = getStructuredAgentSessionHost()
  if (!id || !host?.deps?.store || isBotGroupMemberSession(id)) {
    return null
  }
  const live = resolveLineageRunningSession({ getRecord: host.deps.store.getConversation }, id)
  if (live.kind !== 'here' || live.record.location.workspaceId !== target.workspaceId) {
    return null
  }
  const summary = host.readStatusSummary?.(live.sessionId)
  if (summary?.status === 'attention') {
    return automationRunFailure('botChatWaitingForInput')
  }
  const limit = summary?.usageLimitContinue
  if (limit && (limit.switchResetAt ?? limit.continueAt ?? limit.resetsAt) > now) {
    return automationRunFailure('botChatUsageLimit')
  }
  return null
}

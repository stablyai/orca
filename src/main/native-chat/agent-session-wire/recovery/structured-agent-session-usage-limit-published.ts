import { NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS } from '#shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { AUTO_CONTINUE_GRACE_MS } from '#shared/bots/core/bot-usage-limit-stop'
import type { AgentSessionUsageLimitContinue } from '#shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue-wire'
import type { UsageLimitAccountVerdict } from './structured-agent-session-usage-limit-account-types'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'

/** A usage-limited chat's continue as the host publishes it on the status summary. */
export function publishedUsageLimitContinue(
  cut: { turnItemId: string; resetsAt: number },
  hold: UsageLimitAccountVerdict,
  state: AgentSessionUsageLimitContinue['state']
): AgentSessionUsageLimitContinue {
  return {
    turnItemId: cut.turnItemId,
    resetsAt: cut.resetsAt,
    // While the reset is unknown, `hold.resetsAt` is a reading time, not a reset.
    ...(!hold.unknownReset && hold.resetsAt !== cut.resetsAt ? { continueAt: hold.resetsAt } : {}),
    ...(hold.limitedAccount !== undefined ? { limitedAccount: hold.limitedAccount } : {}),
    ...(hold.limitedAccountMethod ? { limitedAccountMethod: hold.limitedAccountMethod } : {}),
    state
  }
}

/** Whatever kept Orca's continue from coming, a group stops waiting for it a while after the reset. */
export function groupWaitOver(
  id: string,
  cut: HostUsageLimitCut & { resetsAt: number },
  holds: UsageLimitAccountHolds,
  now: number
): boolean {
  if (!isBotGroupMemberSession(id)) {
    return false
  }
  const { unknownReset, resetsAt } = holds.verdict(id, cut, now)
  return now > Math.max(cut.resetsAt, unknownReset ? 0 : resetsAt) + AUTO_CONTINUE_GRACE_MS
}

/** Orca never continues a limit that names no reset or ended over a day ago: how long mail waits. */
export function givenUpLimitWaitOver(
  { turnEndedAt, resetsAt }: Pick<HostUsageLimitCut, 'turnEndedAt' | 'resetsAt'>,
  now: number
): boolean {
  return (
    turnEndedAt !== undefined &&
    (resetsAt === undefined || now - resetsAt > NATIVE_CHAT_USAGE_LIMIT_MAX_OVERDUE_MS) &&
    now > Math.max(turnEndedAt, resetsAt ?? 0) + AUTO_CONTINUE_GRACE_MS
  )
}

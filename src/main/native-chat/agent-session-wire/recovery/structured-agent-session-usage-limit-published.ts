import { isBotGroupMemberSession } from '../../../../shared/bots/bot-group'
import { AUTO_CONTINUE_GRACE_MS } from '../../../../shared/bots/bot-usage-limit-stop'
import type { AgentSessionUsageLimitContinue } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue-wire'
import type { UsageLimitAccountVerdict } from './structured-agent-session-usage-limit-account-types'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { HostUsageLimitCut, SwitchReset } from './structured-agent-session-usage-limit-chain'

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
  cut: HostUsageLimitCut & SwitchReset & { resetsAt: number },
  holds: UsageLimitAccountHolds,
  now: number
): boolean {
  if (!isBotGroupMemberSession(id) || cut.resetFromSwitch) {
    return false
  }
  const { unknownReset, resetsAt } = holds.verdict(id, cut, now)
  return now > Math.max(cut.resetsAt, unknownReset ? 0 : resetsAt) + AUTO_CONTINUE_GRACE_MS
}

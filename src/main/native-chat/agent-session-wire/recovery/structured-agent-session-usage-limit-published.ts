import type { AgentSessionUsageLimitContinue } from '../../../../shared/agent-session/lifecycle/stopping/agent-session-usage-limit-continue-wire'
import type { UsageLimitAccountVerdict } from './structured-agent-session-usage-limit-account-types'
import {
  USAGE_LIMIT_CONTINUE_CHAIN_LIMIT,
  switchFreeIdentity
} from './structured-agent-session-usage-limit-chain'
import { cancelsCut } from './structured-agent-session-usage-limit-disposition'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'

export type UsageLimitContinueAttempt = {
  identity: string
  count: number
  at: number
  unconfirmed?: boolean
}

export function readUsageLimitContinueState(
  id: string,
  read: HostUsageLimitCut | null,
  opts: {
    holds: UsageLimitAccountHolds
    now: number
    cancel: Parameters<typeof cancelsCut>[0]
    attempt: UsageLimitContinueAttempt | undefined
    eligible: (cut: HostUsageLimitCut) => boolean
  }
): AgentSessionUsageLimitContinue | undefined {
  const { holds, now, cancel, attempt, eligible } = opts
  const cut = read && holds.withSwitchReset(id, read)
  if (!cut || !holds.schedulable(id, cut, now)) {
    return undefined
  }
  const hold = holds.verdict(id, cut, now)
  const state = cancelsCut(cancel, cut)
    ? 'cancelled'
    : cut.chain >= USAGE_LIMIT_CONTINUE_CHAIN_LIMIT ||
        (attempt?.identity === switchFreeIdentity(cut) &&
          (attempt.count >= 5 || attempt.unconfirmed))
      ? 'failed'
      : eligible(cut)
        ? 'scheduled'
        : 'off'
  // An unknown reset can be released by fresh room, but no time can be promised yet.
  if (hold.awaitingRoom || (hold.unknownReset && state === 'scheduled')) {
    return undefined
  }
  return publishedUsageLimitContinue(cut, hold, state)
}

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
    state
  }
}

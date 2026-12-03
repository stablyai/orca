import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { StructuredAgentSessionHostDeps } from '../host/structured-agent-session-host-types'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'

export type BlockedSavedAccountTargets = Map<
  AgentSessionRecord['provider'],
  { limitedAccountId: string; blockedIds: Set<string> }
>

export function recordBlockedSavedAccountTarget(
  targets: BlockedSavedAccountTargets,
  blocked: { provider: AgentSessionRecord['provider']; accountId: string } | null
): void {
  if (!blocked) {
    return
  }
  const entry = targets.get(blocked.provider) ?? {
    limitedAccountId: blocked.accountId,
    blockedIds: new Set<string>()
  }
  entry.blockedIds.add(blocked.accountId)
  targets.set(blocked.provider, entry)
}

/** Runs at most one host auto-switch attempt per blocked provider in a sweep pass. Returns true
 *  when at least one provider switched so the controller immediately re-attributes held chats. */
export async function runUsageLimitAutoSwitches(args: {
  targets: BlockedSavedAccountTargets
  holds: Pick<UsageLimitAccountHolds, 'limitedAccountIds'>
  autoSwitchAccount: NonNullable<
    StructuredAgentSessionHostDeps['usageLimitAutoContinue']
  >['autoSwitchAccount']
  logger: StructuredAgentSessionHostDeps['logger']
  now: number
}): Promise<boolean> {
  const { targets, holds, autoSwitchAccount, logger, now } = args
  if (!autoSwitchAccount || targets.size === 0) {
    return false
  }
  let switchedAny = false
  for (const [provider, target] of targets) {
    const knownLimitedAccountIds = holds.limitedAccountIds(provider, now)
    for (const accountId of target.blockedIds) {
      knownLimitedAccountIds.add(accountId)
    }
    const switched = await autoSwitchAccount({
      provider,
      limitedAccountId: target.limitedAccountId,
      knownLimitedAccountIds,
      now
    }).catch((error: unknown) => {
      logger.warn('usage-limit auto-switch failed', {
        scope: 'usage-limit-continue',
        provider,
        error
      })
      return false
    })
    switchedAny ||= switched
  }
  return switchedAny
}

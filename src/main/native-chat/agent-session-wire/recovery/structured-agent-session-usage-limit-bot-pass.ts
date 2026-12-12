import { runBotFallbackSweepPass } from '../../../bots/bot-usage-limit-fallback'
import { USAGE_LIMIT_CONTINUE_SENDS_PER_PASS } from './structured-agent-session-usage-limit-send'
import type { UsageLimitSweepDeps } from './structured-agent-session-host-background'
import type { HostUsageLimitCut } from './structured-agent-session-usage-limit-chain'
import type { UsageLimitAccountHolds } from './structured-agent-session-usage-limit-account-hold'
import type { UsageLimitColdCuts } from './structured-agent-session-usage-limit-cold-cuts'
import type { UsageLimitProviderTracker } from './structured-agent-session-usage-limit-providers'

/** Runs the bot fallback switches of one sweep pass; the chats it switches are returned. */
export function runUsageLimitBotFallbackPass(input: {
  deps: UsageLimitSweepDeps
  providers: UsageLimitProviderTracker
  cold: UsageLimitColdCuts
  holds: UsageLimitAccountHolds
  /** Cancelled cuts, a setting turned off, a sleeping workspace and the chain limit all hold an
   *  automatic fallback back as they hold a continue; a reset time is not required. */
  isContinuable: (id: string, cut: HostUsageLimitCut) => boolean
  /** An account moved this pass, so the provider tracking is stale: the rerun picks the fallbacks. */
  deferred?: boolean
}): Promise<ReadonlySet<string>> {
  const { deps, holds } = input
  if (input.deferred) {
    return Promise.resolve(new Set())
  }
  return runBotFallbackSweepPass(
    deps.botFallback,
    input.providers.sessionIds(),
    input.providers,
    input.cold,
    holds,
    deps.now,
    {
      refreshAttribution: (id, cut) => holds.attribute(id, deps.host, cut, deps.now()),
      isContinuable: input.isContinuable,
      maxSwitches: USAGE_LIMIT_CONTINUE_SENDS_PER_PASS
    }
  )
}

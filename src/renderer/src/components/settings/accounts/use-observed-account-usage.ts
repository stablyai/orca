import { useMemo } from 'react'
import type {
  ProviderRateLimits,
  RateLimitState
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { indexAccountUsageObservations } from '../../../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { ObservedAccountUsage } from '@/lib/provider-accounts/observed-account-plans'
import { useAppStore } from '../../../store/index'

function appendObservedReading(
  inactive: readonly { accountId: string; rateLimits: ProviderRateLimits | null }[] | null,
  reading: ProviderRateLimits | null | undefined
): readonly { accountId: string; rateLimits: ProviderRateLimits | null }[] | null {
  const accountId =
    reading?.usageMetadata?.readingAccount?.accountId ??
    reading?.usageMetadata?.attemptedAccount?.accountId ??
    null
  if (!reading || !accountId) {
    return inactive
  }
  return [...(inactive ?? []), { accountId, rateLimits: reading }]
}

/** Remote rows read only their owner's streamed usage; this desktop's polls describe other logins.
 *  A provider section hidden by search reads nothing, so usage pushes rebuild no index for it. */
export function useObservedAccountUsage({
  isRemoteAccountScope,
  ownerUsage,
  localTargetUsage,
  claudeShown,
  codexShown
}: {
  isRemoteAccountScope: boolean
  ownerUsage: RateLimitState | null
  localTargetUsage?: { claude: ProviderRateLimits | null; codex: ProviderRateLimits | null }
  claudeShown: boolean
  codexShown: boolean
}): { claudeAccountUsage: ObservedAccountUsage; codexAccountUsage: ObservedAccountUsage } {
  const readsLocal = !isRemoteAccountScope
  const usage = isRemoteAccountScope ? ownerUsage : null
  const localClaude = useAppStore((s) => (readsLocal && claudeShown ? s.rateLimits.claude : null))
  const localInactiveClaude = useAppStore((s) =>
    readsLocal && claudeShown ? s.rateLimits.inactiveClaudeAccounts : null
  )
  const localCodex = useAppStore((s) => (readsLocal && codexShown ? s.rateLimits.codex : null))
  const localInactiveCodex = useAppStore((s) =>
    readsLocal && codexShown ? s.rateLimits.inactiveCodexAccounts : null
  )
  const claude = claudeShown ? (usage?.claude ?? localClaude) : null
  const inactiveClaude = claudeShown ? (usage?.inactiveClaudeAccounts ?? localInactiveClaude) : null
  const codex = codexShown ? (usage?.codex ?? localCodex) : null
  const inactiveCodex = codexShown ? (usage?.inactiveCodexAccounts ?? localInactiveCodex) : null
  const targetClaude = readsLocal && claudeShown ? localTargetUsage?.claude : null
  const targetCodex = readsLocal && codexShown ? localTargetUsage?.codex : null
  const claudeAccountUsage = useMemo(
    () =>
      indexAccountUsageObservations(claude, appendObservedReading(inactiveClaude, targetClaude)),
    [claude, inactiveClaude, targetClaude]
  )
  const codexAccountUsage = useMemo(
    () => indexAccountUsageObservations(codex, appendObservedReading(inactiveCodex, targetCodex)),
    [codex, inactiveCodex, targetCodex]
  )
  return { claudeAccountUsage, codexAccountUsage }
}

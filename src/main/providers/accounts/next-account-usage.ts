import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../shared/agent-accounts/host-system-default-usage'
import type { OrderedAccountProvider } from '../../../shared/agent-accounts/provider-account-order'
import { getObservedAccountUsage } from '../../../shared/agent-usage/rate-limits/account-usage-observations'
import type { RateLimitService } from '../../rate-limits/service/rate-limit-service'
import type { RecoveryHistorySubject } from './account-recovery-history'
export function latestAccountReading(
  observations: ReturnType<RateLimitService['cachedAccountUsage']> | undefined,
  accountId: string | null
) {
  return (
    (observations &&
      getObservedAccountUsage(observations, { accountId, runtime: 'host', wslDistro: null })) ??
    null
  )
}

export const recoveryModelWindow = (chats: readonly RecoveryHistorySubject[]) =>
  chats.some((entry) =>
    /^(?:claude-)?fable(?:-|$)/i.test(
      entry.record?.options?.model ?? ('model' in entry ? (entry.model ?? '') : '')
    )
  )
    ? 'fableWeekly'
    : undefined
export function hostCooldownAccountKey(
  provider: OrderedAccountProvider,
  accountId: string | null,
  coveredBySystemDefault = false
): string {
  return coveredBySystemDefault || accountId === null
    ? HOST_SYSTEM_DEFAULT_USAGE_IDS[provider]
    : accountId
}

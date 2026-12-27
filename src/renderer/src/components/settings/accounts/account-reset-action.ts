import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { canOfferAccountReset, type AccountCardResetAction } from './account-card-usage'
import type { AccountsPaneCodexResetAction } from './accounts-pane-types'

/** The pane's one reset action as this account's card shows it; null when it has nothing to show. */
export function accountResetAction({
  reset,
  accountId,
  reading,
  isActive,
  isWsl
}: {
  reset: AccountsPaneCodexResetAction | null | undefined
  accountId: string
  reading: ProviderRateLimits | null
  isActive: boolean
  isWsl: boolean
}): AccountCardResetAction | null {
  if (!reset) {
    return null
  }
  const belongsToAccount =
    reset.redeemingAccountId === undefined
      ? isActive && !isWsl
      : reset.redeemingAccountId === accountId
  const isRedeeming = reset.isRedeeming && belongsToAccount
  const failed = reset.failed && belongsToAccount
  const canRedeem =
    !reset.isRedeeming &&
    canOfferAccountReset({ reading, isActive, isWsl, canRedeemReset: reset.canRedeem })
  if (!canRedeem && !isRedeeming && !failed) {
    return null
  }
  return {
    canRedeem,
    creditCount: reset.creditCount,
    isRedeeming,
    failed,
    tooltip: reset.tooltip,
    onReset: () => reset.onReset(accountId)
  }
}

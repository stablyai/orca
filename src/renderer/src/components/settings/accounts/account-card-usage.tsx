import { Loader2, RefreshCw } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { clampUsedPercent } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { getUsageWindowSections } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getProviderUsageStatusLabel } from '../../../../../shared/agent-usage/status-copy/usage-error-copy'
import { Button } from '../../ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../ui/tooltip'
import {
  AccountUsageGauge,
  AccountUsageNotChecked
} from '../../status-bar/accounts/AccountUsageGauge'
import { AccountRowActionButton } from './provider-account-list'

const REFRESH_FAILED_KEY = 'auto.components.status.bar.tooltip.e740f92596'
const NETWORK_ISSUE_KEY = 'auto.components.status.bar.tooltip.f8f0f9d8cc'
const returnKey = (key: string): string => key

export type AccountCardResetAction = {
  canRedeem: boolean
  creditCount: number
  isRedeeming: boolean
  failed: boolean
  onReset: () => void
}

export function hasExhaustedUsageWindow(reading: ProviderRateLimits): boolean {
  return getUsageWindowSections(reading).some(
    ({ window }) =>
      window !== null && window !== undefined && clampUsedPercent(window.usedPercent) >= 100
  )
}

/** True when a free re-read could change what a Claude or Codex card displays. */
export function needsAccountUsageRefresh(
  reading: ProviderRateLimits | null,
  now = Date.now()
): boolean {
  if (!reading || (reading.provider !== 'claude' && reading.provider !== 'codex')) {
    return false
  }
  const sections = getUsageWindowSections(reading)
  const hasAnyWindow = sections.some(({ window }) => window !== null && window !== undefined)
  if (
    reading.status === 'error' ||
    (reading.status === 'fetching' && !hasAnyWindow && reading.error)
  ) {
    const statusKey = getProviderUsageStatusLabel(reading, returnKey)
    return statusKey === REFRESH_FAILED_KEY || statusKey === NETWORK_ISSUE_KEY
  }
  return sections.some(({ window }) => {
    if (!window) {
      return false
    }
    const used = clampUsedPercent(window.usedPercent)
    return used >= 100 || (used > 0 && window.resetsAt !== null && window.resetsAt <= now)
  })
}

/** True when a Codex card can offer the confirmed Use reset action. */
export function canOfferAccountReset({
  reading,
  isActive,
  isWsl,
  canRedeemReset
}: {
  reading: ProviderRateLimits | null
  isActive: boolean
  isWsl: boolean
  canRedeemReset: boolean
}): boolean {
  return (
    reading !== null &&
    reading.provider === 'codex' &&
    reading.status !== 'error' &&
    isActive &&
    !isWsl &&
    canRedeemReset &&
    (reading.rateLimitResetCredits?.availableCount ?? 0) > 0 &&
    hasExhaustedUsageWindow(reading)
  )
}

function AccountCardResetButton({
  reset,
  t
}: {
  reset: AccountCardResetAction
  t: Translate
}): React.JSX.Element {
  const button = (
    <Button
      variant="outline"
      size="xs"
      disabled={reset.isRedeeming}
      onClick={(event) => {
        event.stopPropagation()
        reset.onReset()
      }}
    >
      {reset.isRedeeming ? <Loader2 className="size-3 animate-spin" /> : null}
      {reset.isRedeeming
        ? t('auto.components.status.bar.StatusBar.25d8bbde69', 'Using reset…')
        : reset.failed
          ? t('accounts.usage.retryReset', 'Retry')
          : t('accounts.usage.useReset', 'Use reset')}
    </Button>
  )
  if (reset.isRedeeming) {
    return button
  }
  const tooltip = reset.failed
    ? t('accounts.usage.retryResetTooltip', "Reset didn't finish. Retry won't use a second credit")
    : t('accounts.usage.useResetTooltip', 'Uses 1 of {{count}} reset credits', {
        count: reset.creditCount,
        defaultValue_one: 'Uses 1 of {{count}} reset credit'
      })
  return (
    <Tooltip>
      <TooltipTrigger asChild>{button}</TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {tooltip}
      </TooltipContent>
    </Tooltip>
  )
}

export function AccountCardUsage({
  provider,
  reading,
  isRefreshing,
  onRefresh,
  refreshDisabled = false,
  showNotChecked = false,
  reset,
  t = translate
}: {
  provider: 'claude' | 'codex'
  reading: ProviderRateLimits | null
  isRefreshing: boolean
  onRefresh?: () => void
  refreshDisabled?: boolean
  showNotChecked?: boolean
  reset?: AccountCardResetAction | null
  t?: Translate
}): React.JSX.Element | null {
  const showReset = Boolean(reset && (reset.canRedeem || reset.isRedeeming || reset.failed))
  const showRefresh = Boolean(onRefresh && needsAccountUsageRefresh(reading))
  const gauge = reading ? (
    <AccountUsageGauge
      limits={reading}
      isFetching={isRefreshing || reading.status === 'fetching'}
    />
  ) : showNotChecked ? (
    <AccountUsageNotChecked />
  ) : null

  if (!showReset && !showRefresh && !gauge) {
    return null
  }

  const refreshLabel =
    provider === 'claude'
      ? t('accounts.usage.refreshClaude', 'Refresh Claude usage')
      : t('accounts.usage.refreshCodex', 'Refresh Codex usage')

  return (
    <>
      {showReset && reset ? <AccountCardResetButton reset={reset} t={t} /> : null}
      {showRefresh && onRefresh ? (
        <AccountRowActionButton
          icon={<RefreshCw className="size-3.5" />}
          label={refreshLabel}
          pending={isRefreshing}
          disabled={refreshDisabled}
          onClick={(event) => {
            event.stopPropagation()
            onRefresh()
          }}
        />
      ) : null}
      {gauge}
    </>
  )
}

import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getUsageWindowSections } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { useAppStore } from '../../../store/index'
import {
  AccountUsageGauge,
  AccountUsageReading,
  AccountUsageUnavailable,
  isClaudeAccountNotChecked
} from '../../status-bar/accounts/AccountUsageGauge'
import { CodexResetActionButton } from '../../status-bar/accounts/CodexResetCredits'
import { canOfferReset, needsUsageRefresh } from '../../status-bar/usage/usage-row-actions'
import { AccountRowActionButton } from './provider-account-list'

const MAX_TIMEOUT_MS = 2_147_483_647
const RESET_WAKE_SLACK_MS = 50

export type AccountCardResetAction = {
  canRedeem: boolean
  creditCount: number
  isRedeeming: boolean
  failed: boolean
  tooltip?: string
  onReset: () => void
}

/** True when a free re-read could change what a Claude or Codex card displays. */
export function needsAccountUsageRefresh(
  reading: ProviderRateLimits | null,
  now = Date.now()
): boolean {
  return Boolean(
    reading &&
    (reading.provider === 'claude' || reading.provider === 'codex') &&
    needsUsageRefresh(reading, now)
  )
}

/** Earliest future reset time across used windows so Refresh appears once a window expires. */
export function getNextAccountUsageResetAt(
  reading: ProviderRateLimits | null,
  now: number
): number | null {
  if (!reading || (reading.provider !== 'claude' && reading.provider !== 'codex')) {
    return null
  }
  let earliest: number | null = null
  for (const { window } of getUsageWindowSections(reading)) {
    if (!window || window.resetsAt === null || !Number.isFinite(window.resetsAt)) {
      continue
    }
    if (!Number.isFinite(window.usedPercent) || window.usedPercent <= 0) {
      continue
    }
    if (window.resetsAt > now && (earliest === null || window.resetsAt < earliest)) {
      earliest = window.resetsAt
    }
  }
  const retryAtMs = reading.status === 'error' ? reading.usageMetadata?.retryAtMs : undefined
  if (
    typeof retryAtMs === 'number' &&
    Number.isFinite(retryAtMs) &&
    retryAtMs > now &&
    (earliest === null || retryAtMs < earliest)
  ) {
    earliest = retryAtMs
  }
  return earliest
}

/** True when an account card can offer the confirmed Use reset action. */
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
  return Boolean(
    reading &&
    !isWsl &&
    reading.status !== 'error' &&
    (reading.rateLimitResetCredits?.availableCount ?? 0) > 0 &&
    canOfferReset(reading, { canRedeemReset, isSelectedAccount: isActive })
  )
}

export function AccountCardUsage({
  provider,
  reading,
  isRefreshing,
  onRefresh,
  refreshDisabled = false,
  unreadAccountId,
  reset,
  t = translate
}: {
  provider: 'claude' | 'codex'
  reading: ProviderRateLimits | null
  isRefreshing: boolean
  onRefresh?: () => void
  refreshDisabled?: boolean
  /** Local Claude account whose missing reading shows as reading or unavailable. */
  unreadAccountId?: string
  reset?: AccountCardResetAction | null
  t?: Translate
}): React.JSX.Element | null {
  const [now, setNow] = useState(() => Date.now())
  const accountReadInFlight = useAppStore((s) =>
    unreadAccountId === undefined || (reading && !isClaudeAccountNotChecked(reading))
      ? false
      : s.rateLimits.inactiveClaudeAccounts.some(
          (account) => account.accountId === unreadAccountId && account.isFetching
        )
  )
  const showReset = Boolean(reset && (reset.canRedeem || reset.isRedeeming || reset.failed))
  const showRefresh = Boolean(onRefresh && needsAccountUsageRefresh(reading, now))
  const nextResetAt = onRefresh && !showRefresh ? getNextAccountUsageResetAt(reading, now) : null

  useEffect(() => {
    if (nextResetAt === null) {
      return
    }
    const remaining = nextResetAt - Date.now()
    const delay = remaining <= 0 ? 0 : Math.min(remaining + RESET_WAKE_SLACK_MS, MAX_TIMEOUT_MS)
    const timer = setTimeout(() => {
      setNow(Date.now())
    }, delay)
    return () => {
      clearTimeout(timer)
    }
  }, [nextResetAt])

  const readInFlight = isRefreshing || accountReadInFlight
  const lapsedWhileReading =
    unreadAccountId !== undefined && readInFlight && isClaudeAccountNotChecked(reading)
  const gauge =
    reading && !lapsedWhileReading ? (
      <AccountUsageGauge
        limits={reading}
        isFetching={isRefreshing || reading.status === 'fetching'}
      />
    ) : unreadAccountId === undefined ? null : readInFlight ? (
      <AccountUsageReading />
    ) : (
      <AccountUsageUnavailable />
    )

  if (!showReset && !showRefresh && !gauge) {
    return null
  }

  const refreshLabel = t(
    'auto.components.status.bar.UsageRosterPanel.refreshProvider',
    'Refresh {{provider}} usage',
    { provider: provider === 'claude' ? 'Claude' : 'Codex' }
  )

  return (
    <>
      {showReset && reset ? (
        <CodexResetActionButton
          resetCreditCount={reset.creditCount}
          isRedeemingReset={reset.isRedeeming}
          resetFailed={reset.failed}
          tooltip={reset.tooltip}
          onReset={reset.onReset}
          stopRowEvents
        />
      ) : null}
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

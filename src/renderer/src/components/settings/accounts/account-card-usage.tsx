import { createContext, useContext, useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getProviderDisplayName,
  getUsageWindowSections,
  isSpendWithoutLimit
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getBlockedUsageWindows } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  AccountUsageNotChecked,
  AccountUsageReading,
  AccountUsageUnavailable,
  isClaudeAccountNotChecked
} from '../../status-bar/accounts/AccountUsageGauge'
import { CodexResetActionButton } from '../../status-bar/accounts/CodexResetCredits'
import { canOfferReset, needsUsageRefresh } from '../../status-bar/usage/usage-row-actions'
import {
  getUsageHeadlineSection,
  usedSections
} from '../../status-bar/usage/usage-headline-sections'
import { formatBalanceOnlyLabel } from '../../status-bar/usage/format-compact-extra-usage'
import { getUsageRosterRowState } from '../../status-bar/usage/usage-roster-row-state'
import { ProviderPanel } from '../../status-bar/usage/provider-usage-panel'
import { UsageUnitLabel } from '../../status-bar/usage/usage-unit-label'
import { formatResetAtCaption } from '../../status-bar/usage/usage-reset-caption'
import { useCurrentUsage, type CurrentUsage } from '../../status-bar/usage/useCurrentUsage'
import { AccountRowActionButton } from './provider-account-list'
import {
  AccountLimit,
  accountUsageWindows,
  LastResetUsage,
  useUsageDisplay
} from './usage/account-usage-limits'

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

export function AccountUsageDetails({
  limits
}: {
  limits: ProviderRateLimits | null
}): React.JSX.Element {
  const display = useUsageDisplay()
  return (
    <ProviderPanel
      p={limits}
      usagePercentageDisplay={display}
      headerAction={<UsageUnitLabel display={display} />}
    />
  )
}

/** False under a collapsed provider, whose account rows stay mounted but need no clock. */
export const AccountRowsShown = createContext(true)

export function AccountUsageSummary({
  limits: observed,
  currentUsage,
  refreshing = false
}: {
  limits: ProviderRateLimits | null
  /** The caller's own useCurrentUsage of `limits`, so one reading runs one clock. */
  currentUsage?: CurrentUsage
  refreshing?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const display = useUsageDisplay()
  const shown = useContext(AccountRowsShown)
  const ownUsage = useCurrentUsage(observed, shown && !currentUsage)
  const { limits: current, lastReset, now } = currentUsage ?? ownUsage
  // A failed read says Stale on every row it kept, so a passed reset changes nothing there.
  const limits = observed?.status === 'error' ? observed : current
  const headline = limits && getUsageHeadlineSection(limits, t)
  if (!headline && lastReset) {
    return (
      <LastResetUsage
        label={
          lastReset.window === observed?.weekly
            ? t('auto.components.status.bar.tooltip.252c096536', 'Weekly')
            : lastReset.label
        }
        window={lastReset.window}
        now={now}
        className={cn(
          'w-48 max-w-full justify-end @max-[340px]/providers:w-full',
          refreshing && 'motion-safe:animate-pulse'
        )}
      />
    )
  }
  if (!headline || !limits || !Number.isFinite(headline.window.usedPercent)) {
    if (limits && !isSpendWithoutLimit(limits.extraUsage) && usedSections(limits, t).length > 0) {
      return <AccountUsageNotChecked provider={limits.provider} />
    }
    if (limits && isClaudeAccountNotChecked(limits)) {
      return (
        <AccountUsageUnavailable
          reason={t(
            'auto.components.status.bar.tooltip.claude.waiting.label',
            'Updates when Claude runs'
          )}
        />
      )
    }
    const balance = limits && limits.status !== 'error' && formatBalanceOnlyLabel(limits, t)
    const state = limits && getUsageRosterRowState(limits, false, t)
    return (
      <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
        {balance ||
          state?.statusLabel ||
          t('auto.components.status.bar.UsageRosterPanel.noUsageData', 'No usage data')}
      </span>
    )
  }
  const windows = accountUsageWindows(limits, headline, observed, now, t)
  const blocked = getBlockedUsageWindows(limits)
  return (
    <span
      className={cn(
        'inline-grid w-48 max-w-full min-w-0 grid-cols-[minmax(2.75rem,auto)_minmax(1rem,1fr)_minmax(4rem,auto)] gap-x-1.5 gap-y-1 text-xs tabular-nums @max-[340px]/providers:w-full',
        refreshing && 'motion-safe:animate-pulse'
      )}
    >
      {windows.map((section) =>
        section.window ? (
          <AccountLimit
            key={section.window.windowMinutes}
            limits={limits}
            section={section}
            display={display}
            blocker={blocked.get(section.window)}
          />
        ) : (
          <span
            key={section.label}
            className="col-span-3 flex justify-between gap-x-1.5 text-muted-foreground"
          >
            <span className="min-w-0 [overflow-wrap:anywhere]">{section.label}</span>
            {section.reset ? (
              <span className="text-right text-foreground">
                {formatResetAtCaption(section.reset, now, intlLocale, t)}
              </span>
            ) : (
              <span>—</span>
            )}
          </span>
        )
      )}
    </span>
  )
}

export function AccountCardUsage({
  provider,
  reading,
  isRefreshing,
  paused = false,
  onRefresh,
  refreshDisabled = false,
  unreadAccountId,
  reset,
  t = translate
}: {
  provider: 'claude' | 'codex' | 'antigravity'
  reading: ProviderRateLimits | null
  isRefreshing: boolean
  paused?: boolean
  onRefresh?: () => void
  refreshDisabled?: boolean
  /** Local Claude account whose missing reading shows as reading or unavailable. */
  unreadAccountId?: string
  reset?: AccountCardResetAction | null
  t?: Translate
}): React.JSX.Element | null {
  const [now, setNow] = useState(() => Date.now())
  const accountReadInFlight = useAppStoreKey('rateLimits', (rateLimits) =>
    unreadAccountId === undefined || (reading && !isClaudeAccountNotChecked(reading))
      ? false
      : rateLimits.inactiveClaudeAccounts.some(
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
  const summary =
    reading && !lapsedWhileReading ? (
      <AccountUsageSummary
        limits={reading}
        refreshing={isRefreshing || reading.status === 'fetching'}
      />
    ) : readInFlight ? (
      <AccountUsageReading />
    ) : unreadAccountId === undefined ? (
      <AccountUsageSummary limits={null} />
    ) : (
      <AccountUsageUnavailable />
    )

  const refreshLabel = t(
    'auto.components.status.bar.UsageRosterPanel.refreshProvider',
    'Refresh {{provider}} usage',
    { provider: getProviderDisplayName(provider) }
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
      {paused ? (
        <span className="flex min-w-0 max-w-full items-center opacity-60 @max-[340px]/providers:w-full">
          {summary}
        </span>
      ) : (
        summary
      )}
    </>
  )
}

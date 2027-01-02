import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { normalizeUsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import {
  getProviderDisplayName,
  getUsageWindowSections,
  isSpendWithoutLimit,
  WEEKLY_WINDOW_MINUTES
} from '#shared/agent-usage/display/usage-provider-windows'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { selectAntigravitySummaryBuckets } from '#shared/agent-usage/rate-limits/antigravity-usage-buckets'
import { getBlockedUsageWindows } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { usageResetTimes } from '#shared/agent-usage/rate-limits/without-reset-windows'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isClaudeAccountNotChecked } from '../../status-bar/accounts/AccountUsageGauge'
import { CodexResetActionButton } from '../../status-bar/accounts/CodexResetCredits'
import { canOfferReset, needsUsageRefresh } from '../../status-bar/usage/usage-row-actions'
import {
  getUsageHeadlineSection,
  shortUsageLabel,
  type UsageSection,
  usedSections
} from '../../status-bar/usage/usage-headline-sections'
import { formatBalanceOnlyLabel } from '../../status-bar/usage/format-compact-extra-usage'
import { formatSummaryPoolGroupLabel } from '../../status-bar/usage/usage-pool-label'
import { formatWindowLabel } from '../../status-bar/usage/rate-limit-window-localized-label'
import { FullSpentBarContext, UsageBar } from '../../status-bar/usage/usage-meter'
import { isUsageDimmed, STRONG_USAGE_TRACK_CLASS } from '../../status-bar/usage/usage-health-tone'
import { formatUsagePercentageLabel } from '../../status-bar/usage/usage-percentage-label'
import { getUsageRosterRowState } from '../../status-bar/usage/usage-roster-row-state'
import { ProviderPanel } from '../../status-bar/usage/provider-usage-panel'
import { UsageUnitLabel } from '../../status-bar/usage/usage-unit-label'
import {
  formatLocalizedResetDuration,
  formatResetsInCaption
} from '../../status-bar/usage/usage-reset-caption'
import { formatBlockedUsageReason } from '../../status-bar/usage/usage-blocked-reason'
import {
  useResetCountdownClock,
  useResetExpiryClock,
  useUsageAfterReset
} from '../../status-bar/usage/useResetCountdownClock'
import {
  ACCOUNT_USAGE_GRID_CLASS,
  EmptyAccountLimit,
  EmptyAccountUsage,
  knownLimitsProvider
} from './account-usage-empty'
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
function needsAccountUsageRefresh(reading: ProviderRateLimits | null, now = Date.now()): boolean {
  return Boolean(
    reading &&
    (reading.provider === 'claude' || reading.provider === 'codex') &&
    needsUsageRefresh(reading, now)
  )
}

/** Earliest future reset time across used windows so Refresh appears once a window expires. */
function getNextAccountUsageResetAt(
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

function useUsageDisplay(): ReturnType<typeof normalizeUsagePercentageDisplay> {
  return normalizeUsagePercentageDisplay(useAppStoreKey('usagePercentageDisplay'))
}

/** Whether Orca is reading a local Claude account it has no numbers for yet. */
function useAccountReadInFlight(
  unreadAccountId: string | undefined,
  reading: ProviderRateLimits | null
): boolean {
  return useAppStoreKey('rateLimits', (rateLimits) =>
    unreadAccountId === undefined || (reading && !isClaudeAccountNotChecked(reading))
      ? false
      : rateLimits.inactiveClaudeAccounts.some(
          (account) => account.accountId === unreadAccountId && account.isFetching
        )
  )
}

export function AccountUsageDetails({
  limits,
  unreadAccountId
}: {
  limits: ProviderRateLimits | null
  /** As on the row, so its details name why it shows no numbers. */
  unreadAccountId?: string
}): React.JSX.Element {
  const t = useTranslate()
  const display = useUsageDisplay()
  const readInFlight = useAccountReadInFlight(unreadAccountId, limits)
  if (!limits || readInFlight) {
    return (
      <p role="status">
        {readInFlight
          ? t('accounts.usageRead.reading', 'Reading usage…')
          : unreadAccountId === undefined
            ? t('auto.components.status.bar.UsageRosterPanel.noUsageData', 'No usage data')
            : t('accounts.usageRead.failed', "Orca couldn't read this account's usage")}
      </p>
    )
  }
  const usage = (
    <ProviderPanel
      p={limits}
      usagePercentageDisplay={display}
      headerAction={<UsageUnitLabel display={display} />}
    />
  )
  return <FullSpentBarContext value>{usage}</FullSpentBarContext>
}

export function AccountUsageSummary({
  limits: reading,
  provider: shownProvider,
  refreshing = false
}: {
  limits: ProviderRateLimits | null
  /** Whose limits to name while there is no reading. */
  provider?: ProviderRateLimits['provider']
  refreshing?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const display = useUsageDisplay()
  const { limits } = useUsageAfterReset(reading)
  const windows = limits ? accountUsageWindows(limits, t) : []
  if (!limits || !windows.some(({ window }) => Number.isFinite(window?.usedPercent))) {
    const provider = knownLimitsProvider(limits?.provider ?? shownProvider)
    const balance = limits && limits.status !== 'error' && formatBalanceOnlyLabel(limits, t)
    const missing = missingUsageReason(limits, t)
    if (provider && !balance && missing.unnamed) {
      return (
        <EmptyAccountUsage provider={provider} reason={missing.reason} loading={missing.loading} />
      )
    }
    return (
      <span className="text-xs text-muted-foreground [overflow-wrap:anywhere]">
        {balance || missing.reason}
      </span>
    )
  }
  const blocked = getBlockedUsageWindows(limits)
  const usage = (
    <span className={cn(ACCOUNT_USAGE_GRID_CLASS, refreshing && 'motion-safe:animate-pulse')}>
      {windows.map((section) =>
        section.window ? (
          <AccountLimit
            key={section.label || section.window.windowMinutes}
            limits={limits}
            section={section}
            display={display}
            blocker={blocked.get(section.window)}
          />
        ) : (
          <EmptyAccountLimit key={section.label} label={section.label} />
        )
      )}
    </span>
  )
  return <FullSpentBarContext value>{usage}</FullSpentBarContext>
}

/** Why a row shows no percentage; `unnamed` when that isn't worth a line of its own. */
function missingUsageReason(
  limits: ProviderRateLimits | null,
  t: Translate
): { reason: string; unnamed: boolean; loading?: boolean } {
  if (limits && !isSpendWithoutLimit(limits.extraUsage) && usedSections(limits, t).length > 0) {
    const reason = t('accounts.usageRead.updatesOnRun', 'Updates the next time {{agent}} runs.', {
      agent: getProviderDisplayName(limits.provider)
    })
    return { reason, unnamed: true }
  }
  if (limits && isClaudeAccountNotChecked(limits)) {
    const reason = t(
      'auto.components.status.bar.tooltip.claude.waiting.label',
      'Updates when Claude runs'
    )
    return { reason, unnamed: true }
  }
  const state = limits && getUsageRosterRowState(limits, false, t)
  if (state?.kind === 'sign-in') {
    return { reason: t('accounts.antigravity.notSignedIn', 'Not signed in'), unnamed: false }
  }
  const named =
    state?.kind === 'error' ||
    limits?.usageMetadata?.ownerNotSetUp ||
    limits?.usageMetadata?.chatBilledMethod ||
    limits?.apiSpend
  return {
    reason:
      state?.statusLabel ??
      t('auto.components.status.bar.UsageRosterPanel.noUsageData', 'No usage data'),
    unnamed: !named,
    loading: state?.kind === 'loading'
  }
}

function accountUsageWindows(
  limits: ProviderRateLimits,
  t: Translate
): (UsageSection | { label: string; window: null })[] {
  if (!knownLimitsProvider(limits.provider)) {
    return usedSections(limits, t)
  }
  const headline = getUsageHeadlineSection(limits, t)
  if (!headline || !Number.isFinite(headline.window.usedPercent)) {
    return []
  }
  if (limits.provider === 'antigravity' && limits.buckets?.length) {
    // Keep each period in place even when agy omits one. Account details show all pools.
    const periods = [300, WEEKLY_WINDOW_MINUTES]
    const pools = selectAntigravitySummaryBuckets(limits.buckets)
      .filter((bucket) => periods.includes(bucket.windowMinutes))
      .sort((a, b) => b.usedPercent - a.usedPercent)
    const first = pools[0]
    if (!first) {
      return [headline]
    }
    const group = formatSummaryPoolGroupLabel(limits, first)
    return periods.map((minutes) => {
      const window = pools.find((bucket) => bucket.windowMinutes === minutes)
      return window
        ? { window, label: window.name }
        : { window: null, label: `${group ?? ''} ${formatWindowLabel(minutes)}`.trim() }
    })
  }
  return limits.weekly && limits.session
    ? [
        { window: limits.weekly, label: '' },
        { window: limits.session, label: '' }
      ]
    : [headline]
}

function AccountLimit({
  limits,
  section,
  display,
  blocker
}: {
  limits: ProviderRateLimits
  section: UsageSection
  display: ReturnType<typeof useUsageDisplay>
  blocker: UsageSection['window'] | undefined
}) {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const resetsAt = blocker ? blocker.resetsAt : section.window.resetsAt
  const now = useResetCountdownClock([resetsAt])
  const blockedReason = formatBlockedUsageReason(limits, blocker, now, t)
  const { usedPercent } = section.window
  const stale = limits.status === 'error' || !Number.isFinite(usedPercent)
  const dimmed = isUsageDimmed(usedPercent, blocker !== undefined, true)
  const period =
    section.window === limits.weekly
      ? t('auto.components.status.bar.tooltip.252c096536', 'Weekly')
      : shortUsageLabel(limits, section, false, t)
  return (
    <span
      className={cn(
        'col-span-4 grid min-w-0 grid-cols-subgrid items-center text-left',
        dimmed && 'opacity-50'
      )}
      title={blockedReason ?? formatResetsInCaption(resetsAt, now, intlLocale, t) ?? undefined}
    >
      <span className="min-w-11 text-muted-foreground wrap-break-word">{period}</span>
      {stale ? (
        <span className="col-span-3 text-right text-status-warning-foreground">
          {t('resourceManager.stale', 'Stale')}
        </span>
      ) : (
        <>
          <UsageBar
            usedPercent={usedPercent}
            display={display}
            tone={dimmed ? 'plain' : 'health'}
            className="h-1 w-full motion-reduce:[&>span]:transition-none"
            trackClassName={STRONG_USAGE_TRACK_CLASS}
          />
          <span className="text-right whitespace-nowrap text-muted-foreground">
            {formatLocalizedResetDuration(resetsAt, now, intlLocale)}
          </span>
          <span className="text-right font-medium text-foreground [overflow-wrap:anywhere]">
            {formatUsagePercentageLabel(usedPercent, display, t)}
          </span>
        </>
      )}
    </span>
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
  provider: 'claude' | 'codex' | 'antigravity'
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
  const accountReadInFlight = useAccountReadInFlight(unreadAccountId, reading)
  const canRedeemReset = reset?.canRedeem === true
  const resetNow = useResetExpiryClock(canRedeemReset && reading ? usageResetTimes(reading) : [])
  const offersReset = reading !== null && canOfferReset(reading, { canRedeemReset, now: resetNow })
  const showReset = Boolean(reset && (offersReset || reset.isRedeeming || reset.failed))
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
      <EmptyAccountUsage
        provider={provider}
        reason={t('accounts.usageRead.reading', 'Reading usage…')}
        loading
      />
    ) : unreadAccountId === undefined ? (
      <AccountUsageSummary limits={null} provider={provider} />
    ) : (
      <EmptyAccountUsage
        provider={provider}
        reason={t('accounts.usageRead.failed', "Orca couldn't read this account's usage")}
      />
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
      {summary}
    </>
  )
}

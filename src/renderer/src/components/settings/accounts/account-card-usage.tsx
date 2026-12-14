import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { normalizeUsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import {
  getProviderDisplayName,
  getUsageWindowSections
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getBlockedUsageWindows } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'
import { useAppStore } from '../../../store/index'
import {
  AccountUsageNotChecked,
  AccountUsageReading,
  AccountUsageUnavailable,
  isClaudeAccountNotChecked
} from '../../status-bar/accounts/AccountUsageGauge'
import { CodexResetActionButton } from '../../status-bar/accounts/CodexResetCredits'
import { canOfferReset, needsUsageRefresh } from '../../status-bar/usage/usage-row-actions'
import {
  getTightestUsageResetAt,
  getTopScopedSection,
  getUsageHeadlineSection,
  shortUsageLabel,
  type UsageSection,
  usedSections
} from '../../status-bar/usage/usage-headline-sections'
import { formatBalanceOnlyLabel } from '../../status-bar/usage/format-compact-extra-usage'
import { UsageBar } from '../../status-bar/usage/usage-meter'
import { getUsageHealthTone } from '../../status-bar/usage/usage-health-tone'
import {
  formatBareUsagePercentage,
  formatUsagePercentageLabel
} from '../../status-bar/usage/usage-percentage-label'
import { getUsageRosterRowState } from '../../status-bar/usage/usage-roster-row-state'
import { ProviderPanel } from '../../status-bar/usage/provider-usage-panel'
import { UsageUnitLabel } from '../../status-bar/usage/usage-unit-label'
import {
  formatLocalizedResetDuration,
  validResetAt
} from '../../status-bar/usage/usage-reset-caption'
import { formatBlockedUsageReason } from '../../status-bar/usage/usage-blocked-reason'
import { useResetCountdownClock } from '../../status-bar/usage/useResetCountdownClock'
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

function useUsageDisplay(): ReturnType<typeof normalizeUsagePercentageDisplay> {
  return normalizeUsagePercentageDisplay(useAppStore((s) => s.usagePercentageDisplay))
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

function useResetLabel(resetsAt: number | null): string | null {
  const intlLocale = useIntlLocale()
  return useNowSnapshot(
    60_000,
    (now) => formatLocalizedResetDuration(resetsAt, now, intlLocale),
    resetsAt !== null
  )
}

const TONE_TEXT = {
  healthy: 'text-foreground',
  warning: 'text-status-warning-foreground',
  urgent: 'text-destructive'
} as const

/** One calm line for a collapsed provider: the tightest window and when it resets. */
export function AccountUsageReadout({ limits }: { limits: ProviderRateLimits }): React.JSX.Element {
  const t = useTranslate()
  const display = useUsageDisplay()
  const headline = getUsageHeadlineSection(limits, t)
  const usable =
    headline && limits.status !== 'error' && Number.isFinite(headline.window.usedPercent)
  const reset = useResetLabel(usable ? getTightestUsageResetAt(limits, headline, t) : null)
  if (!usable) {
    return <AccountUsageSummary limits={limits} />
  }
  const { usedPercent } = headline.window
  return (
    <span className="truncate text-settings-detail tabular-nums">
      <span className={cn('font-medium', TONE_TEXT[getUsageHealthTone(usedPercent)])}>
        {formatUsagePercentageLabel(usedPercent, display, t)}
      </span>
      {reset && <span className="text-muted-foreground"> · {reset}</span>}
    </span>
  )
}

export function AccountUsageSummary({
  limits,
  refreshing = false,
  labeled = true
}: {
  limits: ProviderRateLimits | null
  refreshing?: boolean
  /** False under a list header that already names each window. */
  labeled?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const display = useUsageDisplay()
  const headline = limits && getUsageHeadlineSection(limits, t)
  if (!headline || !limits || !Number.isFinite(headline.window.usedPercent)) {
    if (limits && usedSections(limits, t).length > 0) {
      return <AccountUsageNotChecked />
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
  // Antigravity shows its Gemini pool and its Claude/GPT pool, as Claude and Codex show two windows.
  const scoped = limits.provider === 'antigravity' ? getTopScopedSection(limits, t) : null
  const windows =
    limits.weekly && limits.session && !scoped
      ? [
          { window: limits.weekly, label: '' },
          { window: limits.session, label: '' }
        ]
      : scoped
        ? [headline, scoped]
        : [headline]
  const blocked = getBlockedUsageWindows(limits)
  return (
    <span
      className={cn(
        'flex max-w-full min-w-0 flex-wrap gap-3 text-xs tabular-nums',
        refreshing && 'motion-safe:animate-pulse'
      )}
    >
      {windows.map((section) => (
        <AccountLimit
          key={
            section === scoped ? 'scoped' : section.window === limits.weekly ? 'weekly' : 'primary'
          }
          limits={limits}
          section={section}
          display={display}
          blocker={blocked.get(section.window)}
          labeled={labeled}
        />
      ))}
    </span>
  )
}

function AccountLimit({
  limits,
  section,
  display,
  blocker,
  labeled
}: {
  limits: ProviderRateLimits
  section: UsageSection
  display: ReturnType<typeof useUsageDisplay>
  blocker: UsageSection['window'] | undefined
  labeled: boolean
}) {
  const t = useTranslate()
  const now = useResetCountdownClock([blocker?.resetsAt], blocker !== undefined)
  const blockedReason = formatBlockedUsageReason(limits, blocker, now, t)
  const { usedPercent, resetsAt } = section.window
  const reset = validResetAt(resetsAt)
  const elapsed = useNowSnapshot(
    1_000,
    (now) => reset !== null && reset <= now,
    reset !== null && usedPercent > 0
  )
  const stale =
    limits.status === 'error' || !Number.isFinite(usedPercent) || (elapsed && usedPercent > 0)
  const resetLabel = useResetLabel(stale ? null : reset)
  const period =
    section.window === limits.weekly
      ? t('auto.components.status.bar.tooltip.252c096536', 'Weekly')
      : shortUsageLabel(limits, section, false, t)
  return (
    <span
      className={cn(
        'flex min-w-0 flex-col gap-1',
        labeled ? 'w-36' : 'w-24 @max-[460px]:w-36',
        blocker && 'opacity-50'
      )}
      title={blockedReason ?? `${period} · ${formatUsagePercentageLabel(usedPercent, display, t)}`}
    >
      <span className="flex items-baseline gap-1.5">
        <span
          className={cn(
            'min-w-0 truncate text-muted-foreground',
            !labeled && 'hidden @max-[460px]:inline'
          )}
        >
          {period}
        </span>
        <span
          className={cn(
            'font-medium',
            stale ? 'text-status-warning-foreground' : TONE_TEXT[getUsageHealthTone(usedPercent)]
          )}
        >
          {stale
            ? t('resourceManager.stale', 'Stale')
            : formatBareUsagePercentage(usedPercent, display, t)}
        </span>
        {resetLabel && <span className="ml-auto text-muted-foreground">{resetLabel}</span>}
      </span>
      <UsageBar
        usedPercent={usedPercent}
        display={display}
        className={cn('h-0.5 w-full motion-reduce:[&>span]:transition-none', stale && 'invisible')}
        trackClassName="bg-foreground/10"
      />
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
  const summary =
    reading && !lapsedWhileReading ? (
      <AccountUsageSummary
        limits={reading}
        refreshing={isRefreshing || reading.status === 'fetching'}
        labeled={provider === 'antigravity'}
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
      {summary}
    </>
  )
}

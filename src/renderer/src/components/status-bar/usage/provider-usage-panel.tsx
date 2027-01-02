import { useContext } from 'react'
import { antigravityChatBillingSource } from '@/components/provider-accounts/antigravity-chat-billing-words'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '#shared/agent-usage/rate-limits/rate-limit-types'
import { formatCursorUsageBucketLabel } from '#shared/agent-usage/rate-limits/cursor-usage-buckets'
import {
  formatResetCreditsAvailableLabel,
  type ResetCreditUnsupportedRuntime
} from '../accounts/CodexResetCredits'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  getProviderDisplayName,
  hasUsageData
} from '#shared/agent-usage/display/usage-provider-windows'
import { usageAfterReset } from '#shared/agent-usage/display/usage-after-reset'
import { isCodexUsageSignInRequired } from '#shared/agent-accounts/codex/codex-auth-errors'
import { formatRateLimitUserFacingError } from '#shared/agent-usage/status-copy/rate-limit-user-facing-error'
import {
  getProviderUsageErrorMessage,
  getProviderUsageStatusLabel
} from '#shared/agent-usage/status-copy/usage-error-copy'
import { isMuseUsageNotReported } from '#shared/agent-usage/status-copy/usage-waiting-for-cli'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import { useResetCountdownClock } from '@/components/status-bar/usage/useResetCountdownClock'
import { recomputeOn } from '@/lib/recompute-on'
import { useNowSnapshot } from '@/lib/window-activity/use-now'
import { ProviderExtraUsageSection } from './provider-extra-usage-section'
import { PrepaidBalanceDetails } from './PrepaidBalanceDetails'
import { ProviderUsageErrorMessage } from './provider-usage-error-message'
import {
  formatResetCreditExpiry,
  formatTimeAgo,
  getWindowSections,
  ProviderIcon
} from './provider-usage-labels'
import { formatResetsInCaption } from './usage-reset-caption'
import { getEarlierReadingLabel } from '#shared/agent-usage/status-copy/earlier-reading-copy'
import { FullSpentBarContext, UsageBar, UsageValue } from './usage-meter'
import { isUsageDimmed, STRONG_USAGE_TRACK_CLASS } from './usage-health-tone'
import { formatUsageReading } from './usage-percentage-label'
import { UsageLimitLines } from './UsageLimitLines'
import { UsageReadingTooltip } from './UsageReadingTooltip'
import { formatBlockedUsageReason } from './usage-blocked-reason'
import { usageResetTimes } from '#shared/agent-usage/rate-limits/without-reset-windows'
import { getBlockedUsageWindows } from '#shared/agent-usage/rate-limits/rate-limit-spent-windows'

// Tooltips invert the theme; use background text tokens for legible primary and secondary content.

function ProviderRateLimitWindowSection({
  p,
  window,
  label,
  textClass,
  mutedClass,
  emptyBarClass,
  usagePercentageDisplay,
  now,
  blockedReason
}: {
  p: ProviderRateLimits
  window: RateLimitWindow | null
  label: string
  textClass: string
  mutedClass: string
  emptyBarClass: string
  usagePercentageDisplay: UsagePercentageDisplay
  now: number
  /** Set while a spent window blocks this one; null once that window's known reset has passed. */
  blockedReason?: string | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const fullWhenSpent = useContext(FullSpentBarContext)
  if (!window) {
    return null
  }
  const caption = formatResetsInCaption(window.resetsAt, now, intlLocale, t)
  const dimmed = isUsageDimmed(window.usedPercent, blockedReason !== undefined, fullWhenSpent)

  const line = (
    <div className={`space-y-1.5 ${dimmed ? 'opacity-50' : ''}`} data-usage-window={label}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate">
          <span className={`font-semibold ${textClass}`}>
            {formatCursorUsageBucketLabel(label, t)}
          </span>
          {caption ? <span className={mutedClass}>{` · ${caption}`}</span> : null}
        </span>
        <UsageValue
          usedPercent={window.usedPercent}
          display={usagePercentageDisplay}
          className={`shrink-0 font-semibold ${textClass}`}
        />
      </div>
      {/* Why: fill follows the selected percentage; only this card colors it by consumption. */}
      <UsageBar
        usedPercent={window.usedPercent}
        display={usagePercentageDisplay}
        tone={dimmed ? 'plain' : 'health'}
        className="h-[6px] w-full"
        trackClassName={emptyBarClass}
      />
    </div>
  )
  return (
    <UsageReadingTooltip
      read={() =>
        formatUsageReading(p, { label, window }, usagePercentageDisplay, t, blockedReason)
      }
      title={blockedReason}
    >
      {line}
    </UsageReadingTooltip>
  )
}

export function UsageUpdatedAge({ updatedAt }: { updatedAt: number }): React.JSX.Element {
  const t = useTranslate()
  const time = useNowSnapshot(60_000, () => formatTimeAgo(updatedAt, t))
  return <>{t('auto.components.status.bar.tooltip.updatedAgo', 'Updated {{time}}', { time })}</>
}

export function ProviderPanel({
  p: reading,
  inverted = false,
  className,
  showResetCredits = true,
  usagePercentageDisplay = 'used',
  compact = false,
  embedded = compact,
  headerAction,
  refreshButton,
  usageSignInHint
}: {
  p: ProviderRateLimits | null
  compact?: boolean
  inverted?: boolean
  className?: string
  showResetCredits?: boolean
  usagePercentageDisplay?: UsagePercentageDisplay
  /** Inside an account card that already names the provider; tracks must contrast with the card. */
  embedded?: boolean
  /** Rendered at the right of the provider name line, e.g. the Used/Left column toggle. */
  headerAction?: React.ReactNode
  refreshButton?: React.ReactNode
  usageSignInHint?: string
}): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const now = useResetCountdownClock(
    reading ? usageResetTimes(reading) : [],
    true,
    compact || !embedded
  )
  const p = reading && usageAfterReset(reading, now)
  const signInRequired = p?.status === 'error' && isCodexUsageSignInRequired(p)
  const windowSections = p && !signInRequired ? getWindowSections(p, t) : []
  const blocked = p ? getBlockedUsageWindows(p) : null
  const textClass = inverted ? 'text-background' : 'text-foreground'
  const mutedClass = inverted ? 'text-background/60' : 'text-muted-foreground'
  const faintClass = inverted ? 'text-background/50' : 'text-muted-foreground/80'
  const dividerClass = inverted ? 'border-background/15' : 'border-border/70'
  const emptyBarClass = inverted
    ? 'bg-background/20'
    : embedded
      ? STRONG_USAGE_TRACK_CLASS
      : 'bg-muted'

  if (!p) {
    return (
      <span className={`text-xs ${mutedClass}`}>
        {t('auto.components.status.bar.tooltip.6d6df77f41', 'No data available')}
      </span>
    )
  }

  const name = getProviderDisplayName(p.provider)

  if (p.status === 'unavailable') {
    return (
      <div className={`text-xs ${className ?? 'w-full'}`}>
        {embedded ? null : (
          <div className={`flex items-center gap-1.5 font-medium ${textClass}`}>
            <ProviderIcon provider={p.provider} />
            {name}
          </div>
        )}
        <div className={mutedClass}>
          {antigravityChatBillingSource(p.usageMetadata?.chatBilledMethod, t)?.detail ||
            formatRateLimitUserFacingError(p.error, t) ||
            t('auto.components.status.bar.tooltip.1292d4f2ee', 'Unavailable')}
        </div>
      </div>
    )
  }

  if (p.status === 'error' && (signInRequired || !hasUsageData(p))) {
    return (
      <div className={`text-xs ${className ?? 'w-full'}`}>
        {embedded ? null : (
          <div className="flex items-center justify-between gap-2">
            <div className={`flex items-center gap-1.5 font-medium ${textClass}`}>
              <ProviderIcon provider={p.provider} />
              {name}
            </div>
            {refreshButton}
          </div>
        )}
        <div className={embedded ? undefined : 'mt-2'}>
          <ProviderUsageErrorMessage
            label={getProviderUsageStatusLabel(p, t)}
            message={usageSignInHint ?? getProviderUsageErrorMessage(p, t)}
            detail={signInRequired ? (p.error ?? undefined) : undefined}
            inverted={inverted}
          />
        </div>
      </div>
    )
  }

  const hasOwnStatusCopy =
    p.usageMetadata?.refreshNeedsGhSetup ||
    isMuseUsageNotReported(p) ||
    (p.provider === 'deepseek' && p.usageMetadata?.failureKind === 'stale-token')
  // Older hosts still report Claude resets.
  const rawResetCount =
    showResetCredits && p.provider !== 'claude' ? (p.rateLimitResetCredits?.availableCount ?? 0) : 0
  const resetCreditCount = rawResetCount > 0 ? rawResetCount : null
  const resetCreditUnsupported: ResetCreditUnsupportedRuntime | undefined =
    p.provider === 'antigravity'
      ? 'antigravity'
      : p.usageMetadata?.readingAccount?.runtime === 'wsl'
        ? 'wsl'
        : undefined
  const resetCreditExpiry =
    resetCreditCount !== null
      ? recomputeOn([now], () =>
          formatResetCreditExpiry(p.rateLimitResetCredits?.nextExpiresAt, resetCreditCount, t)
        )
      : null

  return (
    <div className={`${className ?? 'w-full'} ${compact ? 'space-y-2' : 'space-y-3'} text-xs`}>
      {compact && blocked ? (
        <UsageLimitLines
          limits={p}
          sections={windowSections}
          blocked={blocked}
          display={usagePercentageDisplay}
          now={now}
        />
      ) : null}
      {!embedded || (compact && resetCreditCount !== null) ? (
        <div>
          {embedded ? null : (
            <>
              <div className="flex items-center justify-between gap-2">
                <div className={`flex items-center gap-1.5 text-[13px] font-medium ${textClass}`}>
                  <ProviderIcon provider={p.provider} />
                  {name}
                </div>
                {headerAction}
              </div>
              <div className={`flex items-center gap-1 ${faintClass}`}>
                {getEarlierReadingLabel(p, t, intlLocale) ??
                  (p.updatedAt ? (
                    <UsageUpdatedAge updatedAt={p.updatedAt} />
                  ) : (
                    t('auto.components.status.bar.tooltip.notYetUpdated', 'Not yet updated')
                  ))}
                {refreshButton}
              </div>
            </>
          )}
          {resetCreditCount !== null ? (
            <div className={mutedClass}>
              {resetCreditUnsupported
                ? formatResetCreditsAvailableLabel(resetCreditCount, resetCreditUnsupported, t)
                : t(
                    'auto.components.status.bar.tooltip.rateLimitResetsAvailable',
                    '{{count}} resets available',
                    {
                      count: resetCreditCount,
                      defaultValue_one: '{{count}} reset available'
                    }
                  )}
            </div>
          ) : null}
          {resetCreditExpiry ? <div className={faintClass}>{resetCreditExpiry}</div> : null}
        </div>
      ) : null}

      {embedded ? null : <div className={`border-t ${dividerClass}`} />}

      {(compact ? [] : windowSections).map((s) => (
        <ProviderRateLimitWindowSection
          key={s.label}
          p={p}
          window={s.window}
          label={s.label}
          textClass={textClass}
          mutedClass={mutedClass}
          emptyBarClass={emptyBarClass}
          usagePercentageDisplay={usagePercentageDisplay}
          now={now}
          blockedReason={
            s.window && blocked?.has(s.window)
              ? formatBlockedUsageReason(p, blocked.get(s.window), now, t)
              : undefined
          }
        />
      ))}

      {!compact && p.provider === 'radius' && p.usageMetadata?.radiusPlanOverflow === false ? (
        <div className={faintClass}>
          {t(
            'auto.components.status.bar.provider.extra.usage.section.radiusOverflowOff',
            'Pay-as-you-go overflow is off, so the budget is a hard stop'
          )}
        </div>
      ) : null}

      {p.extraUsage ? (
        <ProviderExtraUsageSection
          balance={p.extraUsage}
          provider={p.provider}
          textClass={textClass}
          mutedClass={mutedClass}
          faintClass={faintClass}
          emptyBarClass={emptyBarClass}
          usagePercentageDisplay={usagePercentageDisplay}
        />
      ) : null}

      {p.prepaidBalance ? (
        <PrepaidBalanceDetails
          balance={p.prepaidBalance}
          textClass={textClass}
          mutedClass={mutedClass}
          faintClass={faintClass}
        />
      ) : null}

      {p.error ? (
        <ProviderUsageErrorMessage
          label={hasOwnStatusCopy ? getProviderUsageStatusLabel(p, t) : undefined}
          message={
            hasOwnStatusCopy
              ? getProviderUsageErrorMessage(p, t)
              : formatRateLimitUserFacingError(p.error, t)
          }
          stale={hasUsageData(p)}
          inverted={inverted}
        />
      ) : null}
    </div>
  )
}

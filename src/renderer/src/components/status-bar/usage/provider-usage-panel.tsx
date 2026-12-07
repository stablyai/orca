import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import {
  createPoolGroupLabelIndex,
  isGroupedUsagePool,
  type PoolGroupLabelIndex
} from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { validResetAt } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { ClaudeIcon, MiniMaxIcon, OpenAIIcon, OpenCodeGoIcon } from '../accounts/provider-icons'
import {
  formatResetCreditsAvailableLabel,
  type ResetCreditUnsupportedRuntime
} from '../accounts/CodexResetCredits'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import {
  getProviderDisplayName,
  getUsageWindowSections,
  hasUsageData,
  type UsageWindowSection
} from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { isCodexUsageSignInRequired } from '../../../../../shared/agent-accounts/codex/codex-auth-errors'
import { formatRateLimitUserFacingError } from '../../../../../shared/agent-usage/status-copy/rate-limit-user-facing-error'
import {
  formatKimiSessionExpired,
  getProviderUsageErrorMessage,
  getProviderUsageStatusLabel
} from '../../../../../shared/agent-usage/status-copy/usage-error-copy'
import type { UsagePercentageDisplay } from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { useResetCountdownClock } from '@/components/status-bar/usage/useResetCountdownClock'
import { recomputeOn } from '@/lib/recompute-on'
import { ProviderExtraUsageSection } from './provider-extra-usage-section'
import { PrepaidBalanceDetails } from './PrepaidBalanceDetails'
import { ProviderUsageErrorMessage } from './provider-usage-error-message'
import { formatCompactResetDuration, formatWindowLabel } from './rate-limit-window-localized-label'
import { formatPoolCardLabel } from './usage-pool-label'
import { formatResetsInCaption } from './usage-reset-caption'
import { UsageBar, UsageValue } from './usage-meter'

export function formatTimeAgo(ts: number, t: Translate = translate): string {
  const diff = Date.now() - ts
  if (diff < 60_000) {
    return t('auto.components.status.bar.tooltip.justNow', 'just now')
  }
  const mins = Math.floor(diff / 60_000)
  if (mins < 60) {
    return t('auto.components.status.bar.tooltip.minutesAgo', '{{minutes}}m ago', {
      minutes: mins
    })
  }
  const hours = Math.floor(mins / 60)
  return t('auto.components.status.bar.tooltip.hoursAgo', '{{hours}}h ago', { hours })
}

export function formatResetCreditExpiry(
  expiresAt: number | null | undefined,
  count: number,
  t: Translate = translate
): string | null {
  // Why truthy: a zero expiry has always meant none reported.
  if (!expiresAt || validResetAt(expiresAt) === null) {
    return null
  }
  const duration = formatCompactResetDuration(expiresAt - Date.now(), t)
  if (duration === 'now') {
    return count > 1
      ? t('auto.components.status.bar.tooltip.7ec6e030a0', 'Next expires now')
      : t('auto.components.status.bar.tooltip.d1e442a9e5', 'Expires now')
  }
  return count > 1
    ? t('auto.components.status.bar.tooltip.6cf9eaed10', 'Next expires in {{value0}}', {
        value0: duration
      })
    : t('auto.components.status.bar.tooltip.20ad66aed1', 'Expires in {{value0}}', {
        value0: duration
      })
}

const AGENT_ICON_PROVIDERS = [
  'gemini',
  'kimi',
  'antigravity',
  'grok',
  'zcode',
  'muse',
  'cursor',
  'copilot'
] as const

export function ProviderIcon({
  provider,
  size = 13
}: {
  provider: string
  size?: number
}): React.JSX.Element {
  if (provider === 'codex') {
    return <OpenAIIcon size={size} />
  }
  if (provider === 'opencode-go') {
    return <OpenCodeGoIcon size={size} />
  }
  if (provider === 'minimax') {
    return <MiniMaxIcon size={size} />
  }
  if (provider === 'deepseek') {
    return <AgentIcon agent="dsh" size={size} />
  }
  const agent = AGENT_ICON_PROVIDERS.find((entry) => entry === provider)
  if (agent) {
    return <AgentIcon agent={agent} size={size} />
  }
  return <ClaudeIcon size={size} />
}

export function getWindowSections(
  p: ProviderRateLimits,
  t?: Translate
): { label: string; window: RateLimitWindow | null }[] {
  const poolLabels = createPoolGroupLabelIndex(p.buckets ?? [])
  return getUsageWindowSections(p).map((section) => ({
    label: getWindowSectionLabel(section, poolLabels, t),
    window: section.window
  }))
}

function getWindowSectionLabel(
  section: UsageWindowSection,
  poolLabels: PoolGroupLabelIndex,
  t: Translate = translate
): string {
  switch (section.kind) {
    case 'bucket':
      return isGroupedUsagePool(section.window)
        ? formatPoolCardLabel(section.window, poolLabels, t)
        : section.name
    case 'session':
      // Why: name the window by its length ("5h") when known, matching the roster and status bar.
      return section.window && section.window.windowMinutes > 0
        ? formatWindowLabel(section.window.windowMinutes)
        : t('auto.components.status.bar.tooltip.94038ad2fa', 'Session')
    case 'weekly':
      return t('auto.components.status.bar.tooltip.252c096536', 'Weekly')
    case 'fableWeekly':
      return t('auto.components.status.bar.tooltip.a79c64f87e', 'Fable')
    case 'monthly':
      return t('auto.components.status.bar.tooltip.7f7f208060', 'Monthly')
    case 'plan':
      return t('auto.components.status.bar.tooltip.cursor.plan', 'Plan')
    case 'mcp':
      return t('auto.components.status.bar.tooltip.zcode.mcp', 'MCP')
  }
}

// Tooltips invert the theme; use background text tokens for legible primary and secondary content.

function ProviderRateLimitWindowSection({
  window,
  label,
  textClass,
  mutedClass,
  emptyBarClass,
  usagePercentageDisplay,
  now
}: {
  window: RateLimitWindow | null
  label: string
  textClass: string
  mutedClass: string
  emptyBarClass: string
  usagePercentageDisplay: UsagePercentageDisplay
  now: number
}): React.JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  if (!window) {
    return null
  }
  const caption = formatResetsInCaption(window.resetsAt, now, intlLocale, t)

  return (
    <div className="space-y-1.5" data-usage-window={label}>
      <div className="flex items-baseline justify-between gap-2">
        <span className="min-w-0 truncate">
          <span className={`font-semibold ${textClass}`}>{label}</span>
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
        tone="health"
        className="h-[6px] w-full"
        trackClassName={emptyBarClass}
      />
    </div>
  )
}

export function ProviderPanel({
  p,
  inverted = false,
  className,
  showResetCredits = true,
  usagePercentageDisplay = 'used',
  embedded = false,
  headerAction,
  refreshButton,
  usageSignInHint
}: {
  p: ProviderRateLimits | null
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
  const signInRequired = p?.status === 'error' && isCodexUsageSignInRequired(p)
  const windowSections = p && !signInRequired ? getWindowSections(p, t) : []
  const now = useResetCountdownClock(windowSections.map((section) => section.window?.resetsAt))
  const textClass = inverted ? 'text-background' : 'text-foreground'
  const mutedClass = inverted ? 'text-background/60' : 'text-muted-foreground'
  const faintClass = inverted ? 'text-background/50' : 'text-muted-foreground/80'
  const dividerClass = inverted ? 'border-background/15' : 'border-border/70'
  const emptyBarClass = inverted ? 'bg-background/20' : embedded ? 'bg-foreground/10' : 'bg-muted'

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
          <div className="flex items-center justify-between gap-2">
            <div className={`flex items-center gap-1.5 font-medium ${textClass}`}>
              <ProviderIcon provider={p.provider} />
              {name}
            </div>
            {refreshButton}
          </div>
        )}
        <div className={mutedClass}>
          {formatRateLimitUserFacingError(p.error, t) ||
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

  const updatedAt = p.updatedAt
  const observedAtMs = p.usageMetadata?.observedAtMs
  const probeMode = p.usageMetadata?.probeMode
  const isStaleReading = p.usageMetadata?.stale === true
  // Why: both labels read Date.now(); recomputeOn ties React Compiler's cache to the clock tick.
  const updatedAgo = updatedAt
    ? t('auto.components.status.bar.tooltip.updatedAgo', 'Updated {{time}}', {
        time: recomputeOn([now], () => formatTimeAgo(updatedAt, t))
      })
    : t('auto.components.status.bar.tooltip.notYetUpdated', 'Not yet updated')
  const rawResetCount = showResetCredits ? (p.rateLimitResetCredits?.availableCount ?? 0) : 0
  const resetCreditCount = rawResetCount > 0 ? rawResetCount : null
  const resetCreditUnsupported: ResetCreditUnsupportedRuntime | undefined =
    p.provider === 'antigravity'
      ? 'antigravity'
      : p.usageMetadata?.readingAccount?.runtime === 'wsl'
        ? 'wsl'
        : undefined
  const probeMetaLabel =
    probeMode === 'active-probe'
      ? t('auto.components.status.bar.tooltip.probeRefresh', 'Probe refresh')
      : probeMode === 'passive' && p.provider === 'muse'
        ? t('auto.components.status.bar.tooltip.passiveCheck', 'Passive check')
        : null
  const observedAgo =
    typeof observedAtMs === 'number' && Number.isFinite(observedAtMs)
      ? t('auto.components.status.bar.tooltip.observedAgo', 'Observed {{time}}', {
          time: recomputeOn([now], () => formatTimeAgo(observedAtMs, t))
        })
      : null
  const resetCreditExpiry =
    resetCreditCount !== null
      ? recomputeOn([now], () =>
          formatResetCreditExpiry(p.rateLimitResetCredits?.nextExpiresAt, resetCreditCount, t)
        )
      : null

  return (
    <div className={`${className ?? 'w-full'} space-y-3 text-xs`}>
      {!embedded ? (
        <div>
          <div className="flex items-center justify-between gap-2">
            <div className={`flex items-center gap-1.5 text-[13px] font-medium ${textClass}`}>
              <ProviderIcon provider={p.provider} />
              {name}
            </div>
            {headerAction}
          </div>
          <div className={`flex items-center gap-1 ${faintClass}`}>
            {updatedAgo}
            {refreshButton}
          </div>
          {probeMetaLabel || observedAgo ? (
            <div className={faintClass}>
              {[probeMetaLabel, observedAgo].filter(Boolean).join(' · ')}
            </div>
          ) : null}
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

      {windowSections.map((s) => (
        <ProviderRateLimitWindowSection
          key={s.label}
          window={s.window}
          label={s.label}
          textClass={textClass}
          mutedClass={mutedClass}
          emptyBarClass={emptyBarClass}
          usagePercentageDisplay={usagePercentageDisplay}
          now={now}
        />
      ))}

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
          label={
            p.provider === 'deepseek' && p.usageMetadata?.failureKind === 'stale-token'
              ? getProviderUsageStatusLabel(p, t)
              : undefined
          }
          message={
            formatKimiSessionExpired(p, t) ??
            (p.provider === 'deepseek' && p.usageMetadata?.failureKind === 'stale-token'
              ? getProviderUsageErrorMessage(p, t)
              : p.error)
          }
          stale={hasUsageData(p)}
          inverted={inverted}
        />
      ) : isStaleReading && hasUsageData(p) ? (
        <ErrorMessage
          label={t(
            'auto.components.status.bar.tooltip.staleQuotaLabel',
            'Stale quota — showing last valid reading'
          )}
          message={t(
            'auto.components.status.bar.tooltip.staleQuotaDetail',
            'Refresh or enable the low-cost probe in Settings to recover.'
          )}
          stale
          inverted={inverted}
        />
      ) : null}
    </div>
  )
}

import { antigravityChatBillingSource } from '@/components/provider-accounts/antigravity-chat-billing-words'
import type {
  ProviderRateLimits,
  RateLimitWindow
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { withoutResetWindows } from '../../../../../shared/agent-usage/rate-limits/without-reset-windows'
import {
  createPoolGroupLabelIndex,
  isGroupedUsagePool,
  type PoolGroupLabelIndex
} from '../../../../../shared/agent-usage/display/grouped-usage-pool'
import { formatCursorUsageBucketLabel } from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import { validResetAt } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import { ClaudeIcon, MiniMaxIcon, OpenAIIcon, OpenCodeGoIcon } from '../accounts/provider-icons'
import {
  formatResetCreditsAvailableLabel,
  type ResetCreditUnsupportedRuntime
} from '../accounts/CodexResetCredits'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { Translate } from '@/i18n/use-translate'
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
import { formatBlockedUsageReason } from './usage-blocked-reason'
import { getBlockedUsageWindows } from '../../../../../shared/agent-usage/rate-limits/rate-limit-spent-windows'

export { formatCursorUsageBucketLabel }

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
  now,
  blockedReason
}: {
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
  if (!window) {
    return null
  }
  const caption = formatResetsInCaption(window.resetsAt, now, intlLocale, t)

  return (
    <div
      className={`space-y-1.5 ${blockedReason !== undefined ? 'opacity-50' : ''}`}
      data-usage-window={label}
      title={blockedReason ?? undefined}
    >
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
        tone={blockedReason !== undefined ? 'plain' : 'health'}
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
  const rawWindowSections = p && !signInRequired ? getWindowSections(p, t) : []
  const now = useResetCountdownClock(rawWindowSections.map((section) => section.window?.resetsAt))
  const current = p ? withoutResetWindows(p, now) : null
  const windowSections = current && !signInRequired ? getWindowSections(current, t) : []
  const blocked = current ? getBlockedUsageWindows(current) : null
  const textClass = inverted ? 'text-background' : 'text-foreground'
  const mutedClass = inverted ? 'text-background/60' : 'text-muted-foreground'
  const faintClass = inverted ? 'text-background/50' : 'text-muted-foreground/80'
  const dividerClass = inverted ? 'border-background/15' : 'border-border/70'
  const emptyBarClass = inverted ? 'bg-background/20' : embedded ? 'bg-foreground/10' : 'bg-muted'

  if (!current) {
    return (
      <span className={`text-xs ${mutedClass}`}>
        {t('auto.components.status.bar.tooltip.6d6df77f41', 'No data available')}
      </span>
    )
  }

  const name = getProviderDisplayName(current.provider)

  if (current.status === 'unavailable') {
    return (
      <div className={`text-xs ${className ?? 'w-full'}`}>
        {embedded ? null : (
          <div className={`flex items-center gap-1.5 font-medium ${textClass}`}>
            <ProviderIcon provider={current.provider} />
            {name}
          </div>
        )}
        <div className={mutedClass}>
          {antigravityChatBillingSource(current.usageMetadata?.chatBilledMethod, t)?.detail ||
            formatRateLimitUserFacingError(current.error, t) ||
            t('auto.components.status.bar.tooltip.1292d4f2ee', 'Unavailable')}
        </div>
      </div>
    )
  }

  if (current.status === 'error' && (signInRequired || !hasUsageData(current))) {
    return (
      <div className={`text-xs ${className ?? 'w-full'}`}>
        {embedded ? null : (
          <div className="flex items-center justify-between gap-2">
            <div className={`flex items-center gap-1.5 font-medium ${textClass}`}>
              <ProviderIcon provider={current.provider} />
              {name}
            </div>
            {refreshButton}
          </div>
        )}
        <div className={embedded ? undefined : 'mt-2'}>
          <ProviderUsageErrorMessage
            label={getProviderUsageStatusLabel(current, t)}
            message={usageSignInHint ?? getProviderUsageErrorMessage(current, t)}
            detail={signInRequired ? (current.error ?? undefined) : undefined}
            inverted={inverted}
          />
        </div>
      </div>
    )
  }

  const updatedAt = current.updatedAt
  // Why: both labels read Date.now(); recomputeOn ties React Compiler's cache to the clock tick.
  const updatedAgo = updatedAt
    ? t('auto.components.status.bar.tooltip.updatedAgo', 'Updated {{time}}', {
        time: recomputeOn([now], () => formatTimeAgo(updatedAt, t))
      })
    : t('auto.components.status.bar.tooltip.notYetUpdated', 'Not yet updated')
  const rawResetCount = showResetCredits ? (current.rateLimitResetCredits?.availableCount ?? 0) : 0
  const resetCreditCount = rawResetCount > 0 ? rawResetCount : null
  const resetCreditUnsupported: ResetCreditUnsupportedRuntime | undefined =
    current.provider === 'antigravity'
      ? 'antigravity'
      : current.usageMetadata?.readingAccount?.runtime === 'wsl'
        ? 'wsl'
        : undefined
  const resetCreditExpiry =
    resetCreditCount !== null
      ? recomputeOn([now], () =>
          formatResetCreditExpiry(current.rateLimitResetCredits?.nextExpiresAt, resetCreditCount, t)
        )
      : null

  return (
    <div className={`${className ?? 'w-full'} space-y-3 text-xs`}>
      {!embedded ? (
        <div>
          <div className="flex items-center justify-between gap-2">
            <div className={`flex items-center gap-1.5 text-[13px] font-medium ${textClass}`}>
              <ProviderIcon provider={current.provider} />
              {name}
            </div>
            {headerAction}
          </div>
          <div className={`flex items-center gap-1 ${faintClass}`}>
            {updatedAgo}
            {refreshButton}
          </div>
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
          blockedReason={
            s.window && blocked?.has(s.window)
              ? formatBlockedUsageReason(current, blocked.get(s.window), now, t)
              : undefined
          }
        />
      ))}

      {current.extraUsage ? (
        <ProviderExtraUsageSection
          balance={current.extraUsage}
          provider={current.provider}
          textClass={textClass}
          mutedClass={mutedClass}
          faintClass={faintClass}
          emptyBarClass={emptyBarClass}
          usagePercentageDisplay={usagePercentageDisplay}
        />
      ) : null}

      {current.prepaidBalance ? (
        <PrepaidBalanceDetails
          balance={current.prepaidBalance}
          textClass={textClass}
          mutedClass={mutedClass}
          faintClass={faintClass}
        />
      ) : null}

      {current.error ? (
        <ProviderUsageErrorMessage
          label={
            current.provider === 'deepseek' && current.usageMetadata?.failureKind === 'stale-token'
              ? getProviderUsageStatusLabel(current, t)
              : undefined
          }
          message={
            formatKimiSessionExpired(current, t) ??
            (current.provider === 'deepseek' && current.usageMetadata?.failureKind === 'stale-token'
              ? getProviderUsageErrorMessage(current, t)
              : current.error)
          }
          stale={hasUsageData(current)}
          inverted={inverted}
        />
      ) : null}
    </div>
  )
}

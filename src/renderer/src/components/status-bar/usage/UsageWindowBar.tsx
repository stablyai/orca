import { cn } from '@/lib/class-names'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import {
  getDisplayedUsagePercentage,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'
import { formatCursorUsageBucketLabel } from '../../../../../shared/agent-usage/rate-limits/cursor-usage-buckets'
import { validResetAt } from '../../../../../shared/agent-usage/rate-limits/rate-limit-reset-format'
import type { RateLimitWindow } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getUsageHealthTone, usageBarClass, type UsageBarTone } from './usage-health-tone'
import { UsageBar, UsageValue } from './usage-meter'
import { formatResetsInCaption } from './usage-reset-caption'

const aheadFill =
  'bg-[color-mix(in_srgb,var(--status-warning)_45%,var(--agent-working-text))] dark:bg-[color-mix(in_srgb,color-mix(in_srgb,var(--status-warning)_55%,var(--agent-question))_88%,var(--card))]'

function elapsedPercent(window: RateLimitWindow, now: number): number | null {
  const reset = validResetAt(window.resetsAt)
  const duration = window.windowMinutes * 60_000
  if (
    reset === null ||
    !Number.isFinite(duration) ||
    duration <= 0 ||
    !Number.isFinite(window.usedPercent)
  ) {
    return null
  }
  const remaining = reset - now
  if (remaining <= 0 || remaining > duration) {
    return null
  }
  return ((duration - remaining) * 100) / duration
}

/** The reference follows the display mode: time elapsed for used quota, time left for remaining quota. */
export function UsageWindowBar({
  window,
  display,
  tone = 'health',
  trackClassName,
  showPace,
  now
}: {
  window: RateLimitWindow
  display: UsagePercentageDisplay
  tone?: UsageBarTone
  trackClassName: string
  showPace: boolean
  now: number
}): React.JSX.Element {
  const elapsed = showPace && tone === 'health' ? elapsedPercent(window, now) : null
  if (elapsed === null) {
    return (
      <UsageBar
        usedPercent={window.usedPercent}
        display={display}
        tone={tone}
        className="h-[6px] w-full"
        trackClassName={trackClassName}
      />
    )
  }

  const amount = getDisplayedUsagePercentage(window.usedPercent, display)
  const tick = getDisplayedUsagePercentage(elapsed, display)
  const ahead = display === 'used' ? amount > tick : amount < tick
  // Low-quota yellow and red take precedence over the pace accent.
  const highlight = ahead && getUsageHealthTone(window.usedPercent) === 'healthy'
  const split = highlight && display === 'used'

  return (
    <div data-usage-bar aria-hidden="true" className="relative h-[6px] w-full">
      <div className={cn('flex h-full overflow-hidden rounded-full', trackClassName)}>
        <span
          className={cn(usageBarClass(window.usedPercent), !split && 'rounded-r-full')}
          style={{ width: `${split ? tick : amount}%` }}
        />
        {split && (
          <span
            className={cn('rounded-r-full', aheadFill)}
            style={{ width: `${amount - tick}%` }}
          />
        )}
        {highlight && display === 'remaining' && (
          <span
            className="bg-status-warning/10 text-status-warning/65"
            style={{
              width: `${tick - amount}%`,
              backgroundImage:
                'repeating-linear-gradient(135deg, currentColor 0 1px, transparent 1px 4.5px)'
            }}
          />
        )}
      </div>
      <span
        className={cn(
          'absolute top-1/2 h-3 -translate-x-1/2 -translate-y-1/2 rounded-full bg-foreground/75',
          Math.abs(amount - tick) === 1 ? 'w-px' : 'w-0.5 ring-1 ring-card'
        )}
        style={{ left: `clamp(1px, ${tick}%, calc(100% - 1px))` }}
      />
    </div>
  )
}

export function ProviderRateLimitWindowSection({
  window,
  label,
  textClass,
  mutedClass,
  emptyBarClass,
  usagePercentageDisplay,
  showUsagePace,
  now,
  blockedReason
}: {
  window: RateLimitWindow | null
  label: string
  textClass: string
  mutedClass: string
  emptyBarClass: string
  usagePercentageDisplay: UsagePercentageDisplay
  showUsagePace: boolean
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
      <UsageWindowBar
        window={window}
        display={usagePercentageDisplay}
        tone={blockedReason !== undefined ? 'plain' : 'health'}
        trackClassName={emptyBarClass}
        now={now}
        showPace={showUsagePace}
      />
    </div>
  )
}

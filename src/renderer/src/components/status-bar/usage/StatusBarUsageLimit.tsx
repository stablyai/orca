import React from 'react'
import { Clock } from 'lucide-react'
import type { RateLimitWindow } from '#shared/agent-usage/rate-limits/rate-limit-types'
import type { UsagePercentageDisplay } from '#shared/agent-usage/display/usage-percentage-display'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { formatCompactResetDuration } from './rate-limit-window-localized-label'
import { UsageBar, UsageValue } from './usage-meter'
import { validResetAt } from './usage-reset-caption'

function formatReset(
  window: RateLimitWindow,
  t: Translate,
  now: number = Date.now()
): string | null {
  const resetsAt = validResetAt(window.resetsAt)
  return resetsAt === null || resetsAt <= now ? null : formatCompactResetDuration(resetsAt - now, t)
}

/** One limit in the Detailed status bar: its name, its own bar and number, and optionally its reset. */
export function StatusBarUsageLimit({
  name,
  window,
  display,
  narrow,
  showReset,
  now
}: {
  name: string
  window: RateLimitWindow
  display: UsagePercentageDisplay
  narrow: boolean
  showReset: boolean
  now?: number
}): React.JSX.Element {
  const t = useTranslate()
  const reset = showReset ? formatReset(window, t, now) : null
  return (
    <span className="inline-flex items-center gap-1">
      {name ? <span className="max-w-[120px] truncate text-muted-foreground">{name}</span> : null}
      {/* Why plain: usage is colored only inside a provider's details card, never in the status bar. */}
      <UsageBar
        usedPercent={window.usedPercent}
        display={display}
        trackClassName="bg-foreground/20"
        className={`h-[6px] shrink-0 *:bg-muted-foreground ${narrow ? 'w-6' : 'w-10'}`}
      />
      <UsageValue usedPercent={window.usedPercent} display={display} className="text-foreground" />
      {reset ? (
        <span className="inline-flex items-center gap-[3px] tabular-nums text-muted-foreground">
          <Clock aria-hidden="true" className="size-2.5" />
          {reset}
        </span>
      ) : null}
    </span>
  )
}

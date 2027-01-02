import type React from 'react'
import { formatUiNarrowDurationFromSeconds } from '@/i18n/relative-time-format'
import { cn } from '@/lib/class-names'

/** Time until the budget is full again; `resetAt` is in Unix epoch seconds. */
export function formatApiBudgetReset(resetAt: number, intlLocale: string): string {
  return formatUiNarrowDurationFromSeconds(
    Math.max(0, resetAt - Math.floor(Date.now() / 1000)),
    intlLocale
  )
}

function apiBudgetTone(remaining: number, limit: number): 'ok' | 'warn' | 'crit' {
  if (limit <= 0) {
    return 'ok'
  }
  const pct = remaining / limit
  if (pct < 0.1) {
    return 'crit'
  }
  if (pct < 0.25) {
    return 'warn'
  }
  return 'ok'
}

export function ApiBudgetRow({
  label,
  remaining,
  limit,
  children
}: {
  label: string
  remaining: number
  limit: number
  children: React.ReactNode
}): React.JSX.Element {
  const tone = apiBudgetTone(remaining, limit)
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-muted-foreground">{label}</span>
      <span
        className={cn(
          'tabular-nums text-foreground',
          tone === 'crit' && 'text-red-600 dark:text-red-300',
          tone === 'warn' && 'text-amber-700 dark:text-amber-300'
        )}
      >
        {children}
      </span>
    </div>
  )
}

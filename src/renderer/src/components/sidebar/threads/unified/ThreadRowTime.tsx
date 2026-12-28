import { formatUiShortTimeAgo } from '@/i18n/short-time-ago'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useNowSnapshot } from '@/lib/window-activity/use-now'

/** A row's age, written and sized as that layout's agent rows write theirs, or for a detailed thread's corner. */
export function ThreadRowTime({
  at,
  layout,
  highlighted = false
}: {
  at: number
  layout: 'compact' | 'full' | 'corner'
  /** On the row in front, as a compact agent row brightens its own. */
  highlighted?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const short = useNowSnapshot(30_000, (now) => formatUiShortTimeAgo(at, locale, now))
  const justNow = useNowSnapshot(30_000, (now) => now - at < 60_000, layout === 'full')
  const text =
    layout !== 'full'
      ? short
      : justNow
        ? t('auto.components.dashboard.DashboardAgentRow.justNow', 'just now')
        : t('auto.components.dashboard.DashboardAgentRow.timeAgo', '{{duration}} ago', {
            duration: short
          })
  return (
    <span
      className={cn(
        'pointer-events-none shrink-0 text-right leading-none',
        layout === 'compact' && 'min-w-6 text-3xs tabular-nums',
        layout === 'full' && 'text-[10px] text-muted-foreground/60',
        layout === 'corner' && 'text-2xs tabular-nums text-muted-foreground',
        layout === 'compact' && (highlighted ? 'text-foreground/80' : 'text-muted-foreground/85')
      )}
    >
      {text}
    </span>
  )
}

import { useContext } from 'react'
import { ThreadRowsVisible } from './unified-threads-store'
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
  layout: 'compact' | 'full' | 'corner' | 'title'
  /** On the row in front, as a compact agent row brightens its own. */
  highlighted?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const locale = useIntlLocale()
  const active = useContext(ThreadRowsVisible)
  const short = useNowSnapshot(
    30_000,
    (now) =>
      layout === 'full' && now - at < 60_000 ? null : formatUiShortTimeAgo(at, locale, now),
    active
  )
  const text =
    short === null
      ? t('auto.components.dashboard.DashboardAgentRow.justNow', 'just now')
      : layout === 'full'
        ? t('auto.components.dashboard.DashboardAgentRow.timeAgo', '{{duration}} ago', {
            duration: short
          })
        : short
  return (
    <span
      className={cn(
        'pointer-events-none shrink-0 text-right leading-none',
        layout === 'compact' && 'min-w-6 text-3xs tabular-nums',
        // As a card's title writes its own.
        layout === 'title' && 'min-w-6 text-3xs tabular-nums text-muted-foreground/70',
        layout === 'full' && 'text-[10px] text-muted-foreground/60',
        layout === 'corner' && 'text-2xs tabular-nums text-muted-foreground',
        layout === 'compact' && (highlighted ? 'text-foreground/80' : 'text-muted-foreground/85')
      )}
    >
      {text}
    </span>
  )
}

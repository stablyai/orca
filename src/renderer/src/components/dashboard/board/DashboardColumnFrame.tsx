import { useTranslate } from '@/i18n/use-translate'

/** A board column: neutral frame, label and count, its own scroller, and "None" while empty. */
export function DashboardColumnFrame({
  label,
  count,
  scrollRef,
  children
}: {
  label: string
  count: number
  /** The column's scroller, for virtualized lists. */
  scrollRef?: (element: HTMLDivElement | null) => void
  children: React.ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  return (
    // Cards carry attention color; keep the column neutral to avoid duplicate signaling.
    <section
      aria-label={label}
      className="flex min-w-[264px] flex-1 flex-col rounded-xl border border-border/60 bg-muted/30"
    >
      <header className="flex items-center gap-2 px-3 py-2">
        <span className="text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground">
          {label}
        </span>
        <span className="ml-auto rounded-full bg-background px-1.5 text-[11px] tabular-nums text-muted-foreground">
          {count}
        </span>
      </header>
      <div ref={scrollRef} className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {count === 0 ? (
          <p className="px-1 py-2 text-[11px] text-muted-foreground">
            {t('dashboardPopout.bucket.empty', 'None')}
          </p>
        ) : (
          children
        )}
      </div>
    </section>
  )
}

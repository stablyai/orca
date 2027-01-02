import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'

/** "Workers · 2 running"; with none running, just "Workers". */
export function workersHeading(running: number): string {
  const heading = translate('bots.activity.workers', 'Workers')
  return running === 0
    ? heading
    : `${heading} · ${translate('bots.activity.running', '{{value0}} running', { value0: running })}`
}

export function ActivitySection({
  title,
  count,
  icon,
  action,
  className,
  ref,
  children
}: {
  title: string
  /** How many rows count, after the title; none for 0 or absent. */
  count?: number
  /** A glyph before the title, shared with where the sidebar points here. */
  icon?: React.ReactNode
  /** A control at the heading's end, such as a button that adds a row. */
  action?: React.ReactNode
  className?: string
  ref?: React.Ref<HTMLElement>
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section ref={ref} className={cn('flex flex-col gap-0.5', className)}>
      <div className="flex items-center justify-between gap-2 pb-1 pr-1">
        <h3 className="flex items-center gap-1 px-2 text-xs font-medium text-muted-foreground">
          {icon}
          {title}
          {count ? (
            <span aria-hidden className="font-normal tabular-nums">
              {count}
            </span>
          ) : null}
        </h3>
        {action}
      </div>
      {children}
    </section>
  )
}

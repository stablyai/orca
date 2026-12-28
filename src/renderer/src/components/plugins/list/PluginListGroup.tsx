import { useId } from 'react'
import { cn } from '@/lib/class-names'

// Why CSS, not a JS card count: the column count comes from container queries, so the hidden cards
// track the grid's own breakpoints below (1 column, then 2 from 460px, 3 from 720px, 4 from 1056px).
const GRID_ONE_ROW = [
  '[&>li:nth-child(n+5)]:hidden',
  '@max-[1056px]/plugin-catalog:[&>li:nth-child(n+4)]:hidden',
  '@max-[720px]/plugin-catalog:[&>li:nth-child(n+3)]:hidden',
  '@max-[460px]/plugin-catalog:[&>li:nth-child(n+2)]:hidden'
]

// Compact rows: 1 column, 2 from 600px, 3 from 1400px. The cap applies to the one-column stack only,
// where a chart of twelve would push everything below it off screen.
const COMPACT_ONE_COLUMN_CAP = {
  3: '@max-[600px]/plugin-catalog:[&>li:nth-child(n+4)]:hidden',
  6: '@max-[600px]/plugin-catalog:[&>li:nth-child(n+7)]:hidden'
} as const

type PluginListGroupProps = {
  title: string
  /** Before the title, e.g. a way back out of a narrowed view. */
  leading?: React.ReactNode
  group?: 'popular' | 'themes' | 'newest' | 'browse'
  /** Trust and origin after the title, e.g. "verified · stablyai". */
  detail?: React.ReactNode
  /** Right-aligned control, e.g. See all or a sort. */
  aside?: React.ReactNode
  /** Notice between the heading and the rows (a stale-catalog warning, a load error). */
  notice?: React.ReactNode
  showHeading?: boolean
  /** `grid` lays its children out as catalog cards; `compact` as dense row cards. */
  layout?: 'list' | 'grid' | 'compact'
  /** Compact only: at one column, show at most this many. */
  compactMobileCap?: 3 | 6
  /** Grid only: show one row at the current column count. */
  oneRow?: boolean
  children?: React.ReactNode
}

/** A titled run of plugin cards: a storefront row, All plugins, or Installed. */
export function PluginListGroup({
  title,
  leading,
  group,
  detail,
  aside,
  notice,
  showHeading = true,
  layout = 'list',
  oneRow = false,
  compactMobileCap,
  children
}: PluginListGroupProps): React.JSX.Element {
  const headingId = useId()
  return (
    <section
      data-plugin-group={group}
      aria-labelledby={showHeading ? headingId : undefined}
      aria-label={showHeading ? undefined : title}
    >
      {showHeading ? (
        <div
          data-layout={layout}
          className="@container/plugin-heading flex flex-wrap items-baseline gap-x-2 gap-y-1 px-4 pt-3.5 pb-1.5 data-[layout=compact]:px-0.5 data-[layout=compact]:pt-0 data-[layout=compact]:pb-2.5 data-[layout=grid]:px-0.5 data-[layout=grid]:pt-0 data-[layout=grid]:pb-2.5"
        >
          {leading ? <span className="-my-1 flex shrink-0 self-center">{leading}</span> : null}
          <h3
            id={headingId}
            data-layout={layout}
            className="min-w-0 wrap-anywhere text-2xs font-semibold tracking-[0.05em] text-muted-foreground uppercase data-[layout=compact]:text-sm data-[layout=compact]:tracking-normal data-[layout=compact]:text-foreground data-[layout=compact]:normal-case data-[layout=grid]:text-sm data-[layout=grid]:tracking-normal data-[layout=grid]:text-foreground data-[layout=grid]:normal-case"
          >
            {title}
          </h3>
          {detail ? (
            <span className="min-w-0 wrap-anywhere text-xs text-muted-foreground @max-xl/plugin-heading:order-last @max-xl/plugin-heading:basis-full">
              <span aria-hidden className="@max-xl/plugin-heading:hidden">
                ·{' '}
              </span>
              {detail}
            </span>
          ) : null}
          {aside ? (
            <span className="ml-auto flex shrink-0 items-center gap-1 self-center text-xs text-muted-foreground">
              {aside}
            </span>
          ) : null}
        </div>
      ) : null}
      {notice}
      {/* Why 1056px for four columns: cards stay as wide as three were at the old page width. */}
      {children ? (
        <ul
          data-layout={layout}
          className={cn(
            'list-none data-[layout=grid]:grid data-[layout=grid]:grid-cols-1 data-[layout=grid]:gap-4 data-[layout=grid]:@min-[460px]/plugin-catalog:grid-cols-2 data-[layout=grid]:@min-[720px]/plugin-catalog:grid-cols-3 data-[layout=grid]:@min-[1056px]/plugin-catalog:grid-cols-4',
            layout === 'compact' &&
              'grid grid-cols-1 gap-2 @min-[600px]/plugin-catalog:grid-cols-2 @min-[1400px]/plugin-catalog:grid-cols-3',
            oneRow && GRID_ONE_ROW,
            layout === 'compact' && compactMobileCap && COMPACT_ONE_COLUMN_CAP[compactMobileCap]
          )}
        >
          {children}
        </ul>
      ) : null}
    </section>
  )
}

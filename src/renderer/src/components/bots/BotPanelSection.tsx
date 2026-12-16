import { useId } from 'react'
import { cn } from '@/lib/class-names'
import { BotFoldChevron } from './BotFoldChevron'
import type { BotPanelFold } from './use-bot-panel-fold'

export function BotPanelSectionHeader({
  title,
  fold,
  bodyId,
  summary,
  actions,
  actionsShown = false,
  live
}: {
  title: string
  fold?: BotPanelFold
  bodyId?: string
  /** Quiet text after the title, such as a folded group's count. */
  summary?: React.ReactNode
  /** Idle controls at the end, shown on hover or focus. */
  actions?: React.ReactNode
  /** Shows the idle controls anyway, so focus can move to one. */
  actionsShown?: boolean
  /** Controls at the end that always show, such as a live spinner. */
  live?: React.ReactNode
}): React.JSX.Element {
  const titleId = useId()
  const summaryId = useId()
  return (
    <div className="group/section relative flex h-7 min-w-0 items-center gap-1 px-2">
      {fold ? (
        <button
          type="button"
          // Its name is the header as shown, so a folded count is read with it ("Planned 3, collapsed").
          aria-labelledby={summary ? `${titleId} ${summaryId}` : titleId}
          aria-expanded={fold.open}
          aria-controls={fold.open ? bodyId : undefined}
          className="peer absolute inset-0 cursor-pointer rounded-md hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring"
          onClick={(event) => {
            fold.onOpenChange(!fold.open)
            // A clicked header must not keep focus (and its revealed actions) once the pointer leaves.
            if (event.detail > 0) {
              event.currentTarget.blur()
            }
          }}
        />
      ) : null}
      <span className="pointer-events-none relative mr-1 flex w-4 shrink-0 justify-center text-muted-foreground peer-hover:text-foreground">
        {fold ? <BotFoldChevron open={fold.open} className="size-3.5 text-inherit" /> : null}
      </span>
      <h3
        id={titleId}
        className="pointer-events-none relative min-w-0 truncate text-xs font-semibold text-muted-foreground select-none peer-hover:text-foreground"
      >
        {title}
      </h3>
      {summary ? (
        <span
          id={summaryId}
          className="pointer-events-none relative shrink-0 text-xs text-muted-foreground tabular-nums"
        >
          {summary}
        </span>
      ) : null}
      {actions || live ? (
        <span className="relative ml-auto flex shrink-0 items-center gap-0.5">
          {actions ? (
            <span
              className={cn(
                'flex items-center gap-0.5 group-hover/section:visible group-focus-within/section:visible',
                actionsShown ? 'visible' : 'invisible'
              )}
            >
              {actions}
            </span>
          ) : null}
          {live}
        </span>
      ) : null}
    </div>
  )
}

export function BotPanelSection({
  title,
  fold,
  summary,
  actions,
  actionsShown,
  live,
  folded,
  className,
  ref,
  children
}: {
  title: string
  fold?: BotPanelFold
  summary?: React.ReactNode
  actions?: React.ReactNode
  actionsShown?: boolean
  live?: React.ReactNode
  /** What stays listed under the header while folded. */
  folded?: React.ReactNode
  className?: string
  ref?: React.Ref<HTMLElement>
  children: React.ReactNode
}): React.JSX.Element {
  const bodyId = useId()
  const open = fold?.open ?? true
  return (
    <section ref={ref} className={cn('flex flex-col gap-0.5', className)}>
      <BotPanelSectionHeader
        title={title}
        fold={fold}
        bodyId={bodyId}
        summary={summary}
        actions={actions}
        actionsShown={actionsShown}
        live={live}
      />
      {open ? (
        <div id={bodyId} className="flex flex-col">
          {children}
        </div>
      ) : folded ? (
        <div className="flex flex-col">{folded}</div>
      ) : null}
    </section>
  )
}

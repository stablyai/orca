import React from 'react'
import { AppWindow, SquareArrowOutUpRight } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'

/** Shared dashed muted surface styling for popped-out workspace and bot marker rows in the sidebar. */
export const WINDOW_MARKER_ROW_SURFACE_CLASS_NAME =
  'border-dashed border-worktree-sidebar-foreground/20 bg-worktree-sidebar-accent/15 text-worktree-sidebar-foreground/80 hover:border-solid hover:border-worktree-sidebar-foreground/30 hover:bg-worktree-sidebar-accent/40'

function WindowMarkerPill({
  windowKey,
  className
}: {
  readonly windowKey: string
  readonly className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const lookup = useWindowOwnershipIndex()
  const label = formatWindowLabel(windowKey, lookup.snapshot, t)

  return (
    <span
      data-window-marker-badge={windowKey}
      className={cn(
        'inline-flex h-[18px] shrink-0 items-center gap-1 whitespace-nowrap rounded border border-border/80 bg-background/50 px-1.5 text-3xs font-medium leading-none text-muted-foreground',
        className
      )}
    >
      <AppWindow className="size-2.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  )
}

/** Popped-out window indicator: compact icon with tooltip on sidebar rows, or quiet window-number pill in palettes. */
export const WindowMarkerBadge = React.memo(function WindowMarkerBadge({
  windowKey,
  variant = 'pill',
  className
}: {
  readonly windowKey: string
  readonly variant?: 'pill' | 'icon'
  readonly className?: string
}): React.JSX.Element {
  const t = useTranslate()

  if (variant === 'icon') {
    const poppedOutLabel = t('sidebar.windowMarker.poppedOutTooltip', 'Popped out, click to show')
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            data-window-marker-badge={windowKey}
            role="img"
            aria-label={poppedOutLabel}
            className={cn(
              'inline-flex size-4 shrink-0 items-center justify-center text-muted-foreground',
              className
            )}
          >
            <SquareArrowOutUpRight className="size-3 shrink-0" aria-hidden="true" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {poppedOutLabel}
        </TooltipContent>
      </Tooltip>
    )
  }

  return <WindowMarkerPill windowKey={windowKey} className={className} />
})

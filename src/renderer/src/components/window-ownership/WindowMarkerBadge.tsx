import React from 'react'
import { SquareArrowOutUpRight } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { formatWindowLabel } from '@/lib/workspace/ownership/window-label'
import { useWindowOwnershipIndex } from '@/lib/workspace/ownership/window-ownership-index'

/** Shared surface styling for popped-out bot, workspace, and project marker rows in the sidebar. */
export const WINDOW_MARKER_ROW_SURFACE_CLASS_NAME = 'window-marker-row'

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
      <SquareArrowOutUpRight className="size-2.5 shrink-0" aria-hidden="true" />
      <span>{label}</span>
    </span>
  )
}

/** Popped-out window indicator: compact icon with tooltip on sidebar rows, or quiet window-number pill in palettes. */
export const WindowMarkerBadge = React.memo(function WindowMarkerBadge({
  windowKey,
  variant = 'pill',
  focusable = true,
  className
}: {
  readonly windowKey: string
  readonly variant?: 'pill' | 'icon'
  readonly focusable?: boolean
  readonly className?: string
}): React.JSX.Element {
  const t = useTranslate()

  if (variant === 'icon') {
    const label = t('sidebar.windowMarker.inAnotherWindow', 'In another window')
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <span
            data-window-marker-badge={windowKey}
            // Keeps a parent row's hover card from opening while this icon's tooltip is shown.
            data-activity-thread-control=""
            role="img"
            aria-label={label}
            tabIndex={focusable ? 0 : undefined}
            className={cn(
              'inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring',
              className
            )}
          >
            <SquareArrowOutUpRight className="size-3 shrink-0" aria-hidden="true" />
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {label}
        </TooltipContent>
      </Tooltip>
    )
  }

  return <WindowMarkerPill windowKey={windowKey} className={className} />
})

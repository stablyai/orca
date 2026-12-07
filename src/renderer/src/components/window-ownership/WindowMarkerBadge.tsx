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

/** Second line for popped-out workspace and bot rows: window glyph + italic "In another window" with tooltip. */
export const WindowMarkerLine = React.memo(function WindowMarkerLine({
  windowKey,
  className
}: {
  readonly windowKey: string
  readonly className?: string
}): React.JSX.Element {
  const t = useTranslate()
  const poppedOutLabel = t('sidebar.windowMarker.poppedOutTooltip', 'Popped out, click to show')
  const inAnotherWindowLabel = t('sidebar.windowMarker.inAnotherWindow', 'In another window')

  return (
    <div
      data-window-marker-line=""
      className={cn(
        'flex min-w-0 items-center gap-[5px] text-xs leading-4 text-muted-foreground',
        className
      )}
    >
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="inline-flex min-w-0 items-center gap-[5px]">
            <span
              data-window-marker-badge={windowKey}
              role="img"
              aria-label={poppedOutLabel}
              className="inline-flex size-3 shrink-0 items-center justify-center"
            >
              <SquareArrowOutUpRight className="size-3 shrink-0" aria-hidden="true" />
            </span>
            <span data-window-marker-note="" className="min-w-0 truncate pr-0.5 italic">
              {inAnotherWindowLabel}
            </span>
          </span>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={6}>
          {poppedOutLabel}
        </TooltipContent>
      </Tooltip>
    </div>
  )
})

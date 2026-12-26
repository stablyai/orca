import { useId, type ComponentProps, type ReactNode } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'

/** One link chip: an icon and a short name, cut to fit; the whole name and what a row says is on hover. */
export function BotItemChipButton({
  icon,
  label,
  labelEnd,
  suffix,
  tip,
  tooltip = true,
  tooltipSide = 'bottom',
  className,
  ...buttonProps
}: Omit<ComponentProps<'button'>, 'children'> & {
  icon: ReactNode
  label: string
  /** The name's end, which a long name never cuts. */
  labelEnd?: string
  suffix?: ReactNode
  tip?: string
  /** False when a hover card on the chip already shows what the tooltip would; screen readers still
   *  hear the tip as the chip's description. */
  tooltip?: boolean
  /** Stacked chips open it to the side, so it never covers the next one. */
  tooltipSide?: 'bottom' | 'left'
}): React.JSX.Element {
  const descriptionId = useId()
  const described = !tooltip && Boolean(tip)
  const chip = (
    <button
      type="button"
      {...buttonProps}
      aria-describedby={described ? descriptionId : buttonProps['aria-describedby']}
      className={cn(
        'flex h-6 min-w-0 max-w-60 items-center gap-1.5 rounded-md border border-border bg-background px-1.5 text-xs text-foreground outline-none hover:bg-accent focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:text-muted-foreground disabled:hover:bg-background',
        className
      )}
    >
      <span className="flex size-3.5 shrink-0 items-center justify-center">{icon}</span>
      <span className="flex min-w-0 flex-1">
        <span className="min-w-0 truncate">{label}</span>
        {labelEnd ? <span className="shrink-0 tabular-nums">{labelEnd}</span> : null}
      </span>
      {suffix ? (
        <span className="whitespace-nowrap text-2xs tabular-nums text-muted-foreground">
          {suffix}
        </span>
      ) : null}
    </button>
  )
  if (!tooltip) {
    return described ? (
      <>
        {chip}
        {/* Hidden: read once as the chip's description, never again as loose text. */}
        <span id={descriptionId} hidden>
          {tip}
        </span>
      </>
    ) : (
      chip
    )
  }
  return (
    <Tooltip>
      <TooltipTrigger asChild>{chip}</TooltipTrigger>
      <TooltipContent side={tooltipSide} align="start" className="max-w-80">
        {tip ? `${label}${labelEnd ?? ''} · ${tip}` : `${label}${labelEnd ?? ''}`}
      </TooltipContent>
    </Tooltip>
  )
}

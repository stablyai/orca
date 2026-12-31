import { useCallback, useRef, useState, type ComponentProps, type ReactNode } from 'react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/class-names'

export type AgentPickerRailVariant = 'launch' | 'switcher'

export function AgentPickerRailTab({
  label,
  selected,
  tabStop = selected,
  missing,
  dimmed,
  matched,
  disabledReason,
  variant = 'launch',
  onClick,
  children,
  ref,
  ...trigger
}: ComponentProps<'button'> & {
  label: string
  selected: boolean
  /** Tab lands here; another than `selected` when no tab is. */
  tabStop?: boolean
  missing?: boolean
  dimmed?: boolean
  matched?: boolean
  disabledReason?: string
  variant?: AgentPickerRailVariant
  onClick: () => void
  children: ReactNode
}) {
  const isSwitcher = variant === 'switcher'
  const tooltipLabel = disabledReason ?? label
  const [tipOpen, setTipOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const setButtonRef = useCallback(
    (node: HTMLButtonElement | null) => {
      buttonRef.current = node
      if (typeof ref === 'function') {
        ref(node)
      } else if (ref) {
        ref.current = node
      }
    },
    [ref]
  )
  return (
    <Tooltip
      delayDuration={disabledReason ? 0 : undefined}
      open={tipOpen}
      onOpenChange={setTipOpen}
    >
      <TooltipTrigger asChild>
        <button
          // The context menu trigger above hands its handlers through here.
          {...trigger}
          ref={setButtonRef}
          type="button"
          role="tab"
          tabIndex={tabStop ? 0 : -1}
          aria-selected={selected}
          aria-disabled={disabledReason ? true : undefined}
          aria-label={label}
          aria-description={disabledReason}
          data-dim={dimmed || undefined}
          data-match={matched || undefined}
          // Why: a click keeps focus, and typing, in the search field.
          onMouseDown={(event) => {
            trigger.onMouseDown?.(event)
            event.preventDefault()
          }}
          onPointerDown={(event) => {
            trigger.onPointerDown?.(event)
            // Why: clicking a disabled tab keeps its reason tooltip open instead of dismissing it.
            if (disabledReason) {
              event.preventDefault()
            }
          }}
          onClick={(event) => {
            if (disabledReason) {
              event.preventDefault()
              setTipOpen(true)
            } else {
              onClick()
            }
          }}
          className={cn(
            'relative mx-auto grid size-[30px] shrink-0 place-items-center rounded-[8px] outline-none transition-[color,background-color,opacity] focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset',
            disabledReason
              ? 'cursor-not-allowed text-foreground opacity-40'
              : cn(
                  'cursor-pointer',
                  selected
                    ? 'bg-foreground/14 text-foreground'
                    : isSwitcher
                      ? 'text-foreground hover:bg-foreground/4'
                      : 'text-muted-foreground hover:bg-foreground/4 hover:text-foreground',
                  !isSwitcher &&
                    missing &&
                    (selected ? 'opacity-60' : 'opacity-40 hover:opacity-70'),
                  dimmed && 'opacity-25 hover:opacity-[.78]'
                )
          )}
        >
          {matched ? (
            <span className="absolute right-0.5 top-0.5 size-1 rounded-full bg-foreground/55" />
          ) : null}
          {children}
        </button>
      </TooltipTrigger>
      {/* Beside the rail, so the label never covers the list. */}
      <TooltipContent
        side="left"
        sideOffset={6}
        onPointerDownOutside={(event) => {
          if (
            disabledReason &&
            event.target instanceof Node &&
            buttonRef.current?.contains(event.target)
          ) {
            event.preventDefault()
          }
        }}
      >
        {tooltipLabel}
      </TooltipContent>
    </Tooltip>
  )
}

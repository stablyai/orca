import React from 'react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'

/** An icon button that shows while its port row is hovered; a pointer click gives up focus so it can hide again. */
export function PortRowAction({
  label,
  tooltipClassName,
  onPress,
  children,
  disabled
}: {
  label: string
  tooltipClassName?: string
  disabled?: boolean
  /** Gets the event of a pointer click only: a keyboard click (detail=0) carries no modifier intent. */
  onPress: (event?: React.MouseEvent<HTMLButtonElement>) => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost-muted"
          size="icon-xs"
          disabled={disabled}
          onClick={(event) => {
            const pointerClick = event.detail > 0
            onPress(pointerClick ? event : undefined)
            if (pointerClick) {
              event.currentTarget.blur()
            }
          }}
          aria-label={label}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className={tooltipClassName}>
        {label}
      </TooltipContent>
    </Tooltip>
  )
}

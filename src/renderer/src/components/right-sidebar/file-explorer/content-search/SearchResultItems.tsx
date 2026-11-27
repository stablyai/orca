import type React from 'react'
import { cn } from '@/lib/class-names'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipTrigger, TooltipContent } from '@/components/ui/tooltip'

export function ToggleButton({
  active,
  onClick,
  title,
  children,
  ariaExpanded,
  ariaControls,
  highlighted
}: {
  /** Pressed state; omit for a plain action, such as Clear. */
  active?: boolean
  onClick: () => void
  title: string
  children: React.ReactNode
  ariaExpanded?: boolean
  ariaControls?: string
  /** Tints like pressed without toggle semantics, e.g. a disclosure whose filters are set. */
  highlighted?: boolean
}): React.JSX.Element {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="muted-field-icon"
          size="icon-xs"
          className="shrink-0"
          onClick={onClick}
          aria-label={title}
          aria-pressed={active}
          aria-expanded={ariaExpanded}
          aria-controls={ariaControls}
          data-active={highlighted || undefined}
        >
          {children}
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {title}
      </TooltipContent>
    </Tooltip>
  )
}

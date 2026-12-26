import type React from 'react'
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card'
import { isRowControl, useActivityThreadHoverCardIntent } from './activity-thread-hover-card-intent'

export function ActivityThreadHoverCardRoot({
  open,
  onOpenChange,
  openDelay,
  pointerOpenMode,
  closeDelay,
  enabled = true,
  onPointerInside,
  trigger,
  children
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  openDelay?: number
  pointerOpenMode?: 'rest' | 'immediate'
  closeDelay?: number
  enabled?: boolean
  /** The pointer entered or left the part of the trigger that opens the card. */
  onPointerInside?: (inside: boolean) => void
  trigger: React.ReactElement
  children: React.ReactNode
}): React.JSX.Element {
  const intent = useActivityThreadHoverCardIntent({
    open,
    onOpenChange,
    openDelay,
    pointerOpenMode,
    enabled
  })

  return (
    <HoverCard open={open} onOpenChange={intent.onOpenChange} openDelay={0} closeDelay={closeDelay}>
      <HoverCardTrigger
        asChild
        data-hover-card-resting={intent.resting ? '' : undefined}
        {...intent.triggerHandlers}
        onPointerOver={(event) => {
          intent.triggerHandlers.onPointerOver(event)
          if (isRowControl(event.target)) {
            onPointerInside?.(false)
          } else if (event.pointerType !== 'touch' && event.buttons === 0) {
            onPointerInside?.(true)
          }
        }}
        onPointerLeave={() => {
          intent.triggerHandlers.onPointerLeave()
          onPointerInside?.(false)
        }}
      >
        {trigger}
      </HoverCardTrigger>
      {children}
    </HoverCard>
  )
}

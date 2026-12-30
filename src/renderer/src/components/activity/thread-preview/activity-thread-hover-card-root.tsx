import type React from 'react'
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card'
import {
  HOVER_CARD_CLOSE_GRACE_MS,
  isRowControl,
  useActivityThreadHoverCardIntent
} from './activity-thread-hover-card-intent'

export function ActivityThreadHoverCardRoot({
  open,
  heldOpen,
  onOpenChange,
  pointerOpenMode,
  enabled = true,
  onPointerInside,
  trigger,
  children
}: {
  open: boolean
  heldOpen?: boolean
  onOpenChange: (open: boolean) => void
  pointerOpenMode?: 'rest' | 'immediate'
  enabled?: boolean
  /** The pointer entered or left the part of the trigger that opens the card. */
  onPointerInside?: (inside: boolean) => void
  trigger: React.ReactElement
  children: React.ReactNode
}): React.JSX.Element {
  const intent = useActivityThreadHoverCardIntent({
    open,
    heldOpen,
    onOpenChange,
    pointerOpenMode,
    enabled
  })

  return (
    <HoverCard
      open={open}
      onOpenChange={intent.onOpenChange}
      openDelay={0}
      closeDelay={HOVER_CARD_CLOSE_GRACE_MS}
      contentRef={intent.contentRef}
    >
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
        onPointerLeave={(event) => {
          intent.triggerHandlers.onPointerLeave(event)
          onPointerInside?.(false)
        }}
      >
        {trigger}
      </HoverCardTrigger>
      {children}
    </HoverCard>
  )
}

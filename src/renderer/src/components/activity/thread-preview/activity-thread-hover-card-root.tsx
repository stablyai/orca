import type React from 'react'
import { HoverCard, HoverCardTrigger } from '@/components/ui/hover-card'
import { useActivityThreadHoverCardIntent } from './activity-thread-hover-card-intent'

export function ActivityThreadHoverCardRoot({
  open,
  onOpenChange,
  openDelay,
  pointerOpenMode,
  closeDelay,
  enabled = true,
  trigger,
  triggerRef,
  children
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  openDelay?: number
  pointerOpenMode?: 'rest' | 'immediate'
  closeDelay?: number
  enabled?: boolean
  trigger: React.ReactElement
  triggerRef?: React.Ref<HTMLAnchorElement>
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
        ref={triggerRef}
        data-hover-card-resting={intent.resting ? '' : undefined}
        {...intent.triggerHandlers}
      >
        {trigger}
      </HoverCardTrigger>
      {children}
    </HoverCard>
  )
}

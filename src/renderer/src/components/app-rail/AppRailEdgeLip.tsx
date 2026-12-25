import React from 'react'
import { cn } from '@/lib/class-names'

/**
 * The auto-hidden rail's invisible left-edge hover target. Decorative; keyboard users reach the rail itself, which
 * stays in the tab order.
 */
export function AppRailEdgeLip({
  active,
  handlers
}: {
  active: boolean
  handlers: Pick<React.HTMLAttributes<HTMLElement>, 'onPointerEnter' | 'onPointerLeave'>
}): React.JSX.Element {
  return (
    <div
      aria-hidden
      data-app-rail-edge-lip=""
      className={cn('absolute inset-y-0 left-0 z-30 w-2', !active && 'pointer-events-none')}
      {...handlers}
    />
  )
}

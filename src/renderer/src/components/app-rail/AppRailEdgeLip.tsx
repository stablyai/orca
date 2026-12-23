import React from 'react'
import { cn } from '@/lib/class-names'

/**
 * The invisible left-edge hover target of the auto-hidden rail or workspace list. Decorative; keyboard users reach
 * the rail or list itself, which stays in the tab order.
 */
export function AppRailEdgeLip({
  active,
  className,
  handlers
}: {
  active: boolean
  className?: string
  handlers: Pick<React.HTMLAttributes<HTMLElement>, 'onPointerEnter' | 'onPointerLeave'>
}): React.JSX.Element {
  return (
    <div
      aria-hidden
      data-app-rail-edge-lip=""
      className={cn(
        'absolute inset-y-0 left-0 z-30 w-2',
        !active && 'pointer-events-none',
        className
      )}
      {...handlers}
    />
  )
}

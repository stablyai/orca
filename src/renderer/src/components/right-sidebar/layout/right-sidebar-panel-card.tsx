import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import type { ActivityBarPosition } from '../../../../../shared/ui-chrome/ui-chrome-types'

/** The panel is a card on the canvas like the pane cards; it reaches the window edge unless the side strip sits there. */
export function RightSidebarPanelCard({
  activityBarPosition,
  children
}: {
  activityBarPosition: ActivityBarPosition
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      className={cn(
        'ml-pane-card-gap flex min-h-0 flex-1 flex-col overflow-hidden border border-sidebar-border bg-sidebar',
        activityBarPosition === 'side' ? 'rounded-md' : 'rounded-l-md border-r-0'
      )}
    >
      {children}
    </div>
  )
}

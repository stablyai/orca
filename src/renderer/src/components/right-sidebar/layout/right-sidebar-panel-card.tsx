import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../../store/index'
import { useTabGroupOverlayFrame } from '../../tab-group/retained-pane/use-tab-group-overlay-frame'
import type { ActivityBarPosition } from '../../../../../shared/ui-chrome/ui-chrome-types'

/** The panel is a card on the canvas like the pane cards; it reaches the window edge unless the side strip sits there.
 *  Its outline follows the pane cards': a lone borderless pane leaves it set apart by fill, corners and gap only. */
export function RightSidebarPanelCard({
  activityBarPosition,
  children
}: {
  activityBarPosition: ActivityBarPosition
  children: ReactNode
}): React.JSX.Element {
  const activeWorktreeId = useAppStore((state) => state.activeWorktreeId)
  const lonePane = useTabGroupOverlayFrame(activeWorktreeId ?? '')['data-flush-edges'] !== undefined
  return (
    <div
      className={cn(
        'ml-pane-card-gap flex min-h-0 flex-1 flex-col overflow-hidden border bg-sidebar',
        // Keep the 1px border box either way so nothing shifts when a split opens or closes.
        lonePane ? 'border-transparent' : 'border-sidebar-border',
        activityBarPosition === 'side' ? 'rounded-md' : 'rounded-l-md border-r-0'
      )}
    >
      {children}
    </div>
  )
}

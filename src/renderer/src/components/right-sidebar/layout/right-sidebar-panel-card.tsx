import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import { useAppStore } from '../../../store/index'
import { useTabGroupOverlayFrame } from '../../tab-group/retained-pane/use-tab-group-overlay-frame'
import type { ActivityBarPosition } from '../../../../../shared/ui-chrome/ui-chrome-types'

/** The panel is a card on the canvas like the pane cards; it reaches the window edge unless the side strip sits there.
 *  Its outline follows the pane cards': next to a lone borderless pane it drops to a faint light-only edge. */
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
        'ml-pane-card-gap flex min-h-0 flex-1 flex-col overflow-hidden bg-sidebar',
        // Keep the 1px border box either way so nothing shifts when a split opens or closes. Light canvases
        // match the panel fill, so a lone pane's neighbour keeps a faint edge there; dark separates by fill.
        lonePane
          ? 'border-[color-mix(in_srgb,var(--sidebar-border)_50%,var(--app-canvas))] dark:border-transparent'
          : 'border-sidebar-border',
        // Name each drawn side: a later `.border` rule from another stylesheet chunk overrides `border-r-0`.
        activityBarPosition === 'side' ? 'rounded-md border' : 'rounded-l-md border-y border-l'
      )}
    >
      {children}
    </div>
  )
}

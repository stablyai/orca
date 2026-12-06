import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import type { ActivityBarPosition } from '../../../../../shared/ui-chrome/ui-chrome-types'

/** The panel is a card on the canvas like the pane cards; it reaches the window edge unless the side strip sits there.
 *  Dark separates by fill alone; light canvases match the panel fill, so light keeps a faint edge. */
export function RightSidebarPanelCard({
  activityBarPosition,
  children
}: {
  activityBarPosition: ActivityBarPosition
  children: ReactNode
}): React.JSX.Element {
  return (
    <div
      // The app-rail shell restyles it as the card's right end (main.css [data-shell-card]).
      data-right-sidebar-panel-card=""
      data-activity-bar-position={activityBarPosition}
      className={cn(
        'ml-pane-card-gap flex min-h-0 flex-1 flex-col overflow-hidden bg-sidebar',
        // Keep the 1px border box so nothing shifts; light needs a faint edge where canvas matches fill.
        'border-[color-mix(in_srgb,var(--sidebar-border)_50%,var(--app-canvas))] dark:border-transparent',
        // Name each drawn side: a later `.border` rule from another stylesheet chunk overrides `border-r-0`.
        activityBarPosition === 'side' ? 'rounded-md border' : 'rounded-l-md border-y border-l'
      )}
    >
      {children}
    </div>
  )
}

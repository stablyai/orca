import React from 'react'
import { Crosshair } from 'lucide-react'
import { useRevealCurrentControl } from '@/components/sidebar/worktree-list/navigation/ScrollToCurrentWorkspaceToolbarButton'
import {
  APP_RAIL_ICON_SIZE,
  APP_RAIL_ICON_STROKE_WIDTH,
  AppRailButton,
  RailItem
} from './AppRailButton'

/** The list footer's Reveal current, on the rail above the account button while the Workspaces list is in front. */
export function RevealCurrentRailButton({ tabStop }: { tabStop: boolean }): React.JSX.Element {
  const control = useRevealCurrentControl()
  const unavailable = control.reasonText !== null
  return (
    <RailItem tooltip={control.tooltip}>
      {/* aria-disabled, not disabled: it keeps focus and hover, so its tooltip can say why. */}
      <AppRailButton
        itemId="revealCurrent"
        icon={
          <Crosshair
            size={APP_RAIL_ICON_SIZE}
            strokeWidth={APP_RAIL_ICON_STROKE_WIDTH}
            aria-hidden
          />
        }
        label={control.ariaLabel}
        tabStop={tabStop}
        aria-disabled={unavailable || undefined}
        onClick={control.onClick}
        // Off reads as off: no pointer and a mark that stays dim on hover.
        className={
          unavailable
            ? 'cursor-default hover:bg-transparent [&>svg]:opacity-40 hover:[&>svg]:opacity-40'
            : undefined
        }
      />
    </RailItem>
  )
}

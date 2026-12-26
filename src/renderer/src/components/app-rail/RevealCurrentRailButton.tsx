import React from 'react'
import { Crosshair } from 'lucide-react'
import { useRevealCurrentControl } from '@/components/sidebar/worktree-list/navigation/ScrollToCurrentWorkspaceToolbarButton'
import {
  APP_RAIL_ICON_SIZE,
  APP_RAIL_ICON_STROKE_WIDTH,
  APP_RAIL_ITEM_ATTRIBUTE,
  AppRailButton,
  RailItem
} from './AppRailButton'

/** The list footer's Reveal current, on the rail above the Settings button while the Workspaces list is in front. */
export function RevealCurrentRailButton({ tabStop }: { tabStop: boolean }): React.JSX.Element {
  const control = useRevealCurrentControl()
  const unavailable = control.reasonText !== null
  const buttonRef = React.useRef<HTMLButtonElement | null>(null)
  // Leaving the Workspaces page (or closing the list) from the keyboard removes this button while it has focus;
  // hand focus to the Settings button below it. Layout cleanup runs before the node leaves the DOM.
  React.useLayoutEffect(() => {
    const button = buttonRef.current
    return () => {
      if (!button || document.activeElement !== button) {
        return
      }
      button
        .closest('[role="toolbar"]')
        ?.querySelector<HTMLElement>(`[${APP_RAIL_ITEM_ATTRIBUTE}="settings"]`)
        ?.focus({ preventScroll: true })
    }
  }, [])
  return (
    <RailItem tooltip={control.tooltip}>
      {/* aria-disabled, not disabled: it keeps focus and hover, so its tooltip can say why. */}
      <AppRailButton
        ref={buttonRef}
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

import React from 'react'
import { Kanban } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { TOGGLE_WORKSPACE_BOARD_EVENT } from '@/components/sidebar/workspace-board/surface/useWorkspaceBoardPanel'
import { useWorkspaceBoardOpenState } from '@/components/sidebar/workspace-board/surface/workspace-board-open-state'
import {
  APP_RAIL_ICON_SIZE,
  APP_RAIL_ICON_STROKE_WIDTH,
  APP_RAIL_ITEM_ATTRIBUTE,
  AppRailButton,
  RailItem
} from './AppRailButton'

/** The list footer's Workspace board toggle, on the rail while the Workspaces list is in front. */
export function WorkspaceBoardRailButton({ tabStop }: { tabStop: boolean }): React.JSX.Element {
  const t = useTranslate()
  const open = useWorkspaceBoardOpenState()
  const buttonRef = React.useRef<HTMLButtonElement | null>(null)
  // Same hand-off as Reveal current: if this leaves the rail while focused, focus the account button.
  React.useLayoutEffect(() => {
    const button = buttonRef.current
    return () => {
      if (!button || document.activeElement !== button) {
        return
      }
      button
        .closest('[role="toolbar"]')
        ?.querySelector<HTMLElement>(`[${APP_RAIL_ITEM_ATTRIBUTE}="account"]`)
        ?.focus({ preventScroll: true })
    }
  }, [])
  const label = t('auto.components.sidebar.SidebarToolbar.49f62c5665', 'Workspace board')
  return (
    <RailItem
      tooltip={
        open
          ? t('auto.components.sidebar.SidebarToolbar.a30e34eb5c', 'Close workspace board')
          : label
      }
    >
      <AppRailButton
        ref={buttonRef}
        itemId="workspaceBoard"
        icon={
          <Kanban size={APP_RAIL_ICON_SIZE} strokeWidth={APP_RAIL_ICON_STROKE_WIDTH} aria-hidden />
        }
        label={label}
        pressed={open}
        tabStop={tabStop}
        // A sidebar row dragged onto this button opens the board for a status drop.
        data-workspace-board-toggle=""
        // The sidebar owns the board panel; the same event the app command and shortcut use toggles it.
        onClick={() => window.dispatchEvent(new CustomEvent(TOGGLE_WORKSPACE_BOARD_EVENT))}
      />
    </RailItem>
  )
}

import { memo } from 'react'
import { MobileSourceControlRoutePanel } from '../source-control/MobileSourceControlRoutePanel'
import { MobileFileExplorerPanel } from '../files/explorer/MobileFileExplorerPanel'
import { MobileBotItemsDock } from '../bots/items/MobileBotItemsScreen'
import type { BotPanelOpen } from '../bots/panel/MobileBotPanel'
import type { ActivePanel } from './session-panel-host'

export type SessionDockPanelContentProps = {
  activePanel: Exclude<ActivePanel, null>
  hostId: string
  worktreeId: string
  name: string
  /** Where a docked Items page opens. */
  itemsOpen: BotPanelOpen
  /** Per-session slot so two sessions on the same workspace never read each other's host. */
  itemsSlot?: string
  onRequestClose: () => void
}

// Width-independent panel props let memo skip content rerenders during resize.
export const SessionDockPanelContent = memo(function SessionDockPanelContent({
  activePanel,
  hostId,
  worktreeId,
  name,
  itemsOpen,
  itemsSlot,
  onRequestClose
}: SessionDockPanelContentProps) {
  if (activePanel === 'items') {
    return (
      <MobileBotItemsDock
        hostId={hostId}
        worktreeId={worktreeId}
        slot={itemsSlot}
        open={itemsOpen}
        onClose={onRequestClose}
      />
    )
  }
  // Reuse the source-control hub so dock icon switches retain commit draft, visited tabs and scroll.
  if (activePanel === 'sourceControl' || activePanel === 'pr') {
    return (
      <MobileSourceControlRoutePanel
        hostId={hostId}
        worktreeId={worktreeId}
        name={name}
        embedded
        initialTab={activePanel === 'pr' ? 'pr' : 'changes'}
        onRequestClose={onRequestClose}
      />
    )
  }
  return (
    <MobileFileExplorerPanel
      hostId={hostId}
      worktreeId={worktreeId}
      name={name}
      embedded
      onRequestClose={onRequestClose}
    />
  )
})

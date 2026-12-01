import { getDriverForPty } from '../../../lib/pane-manager/mobile-driver-state'
import { getFitOverrideForPty } from '../../../lib/pane-manager/terminal-fit/mobile-fit-overrides'
import { shouldShowMobileDriverOverlay } from './mobile-driver-overlay-visibility'
import type { ManagedPane } from '../../../lib/pane-manager/pane-manager-types'
import type { TerminalPaneController } from '../controller/use-terminal-pane-controller'

export type HeldPaneViewport = {
  ownerGrid: { cols: number; rows: number }
  onFitHere: (paneGrid: { cols: number; rows: number }) => void
}

/** A terminal pane held at another desktop's or web client's size, unless a driver banner or the find bar owns that spot. */
export function getHeldPaneViewport(
  controller: Pick<
    TerminalPaneController,
    'activePane' | 'chatLeafId' | 'effectiveChatViewMode' | 'paneTransportsRef' | 'searchOpen'
  >,
  pane: ManagedPane
): HeldPaneViewport | null {
  const { activePane, chatLeafId, effectiveChatViewMode, paneTransportsRef, searchOpen } =
    controller
  const ptyId = paneTransportsRef.current.get(pane.id)?.getPtyId()
  if (!ptyId) {
    return null
  }
  const fitOverride = getFitOverrideForPty(ptyId)
  if (
    fitOverride?.mode !== 'remote-desktop-fit' ||
    shouldShowMobileDriverOverlay(getDriverForPty(ptyId).kind, fitOverride.mode) ||
    (effectiveChatViewMode && pane.leafId === chatLeafId) ||
    (searchOpen && activePane?.id === pane.id)
  ) {
    return null
  }
  return {
    ownerGrid: fitOverride,
    onFitHere: (grid) => {
      paneTransportsRef.current.get(pane.id)?.claimViewport?.(grid.cols, grid.rows)
      pane.terminal.focus()
    }
  }
}

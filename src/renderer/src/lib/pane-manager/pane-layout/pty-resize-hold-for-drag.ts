import { SYNC_FIT_PANES_EVENT } from '@/constants/terminal'
import { holdPtyResizesForPaneSubtrees } from './pane-pty-resize-hold'

/** Holds PTY sizes while a panel edge is dragged: inline TUIs leave a stale copy in scrollback per width. */
export function holdPtyResizesForPanelDrag(): () => void {
  // Terminals render in overlays outside the dragged panel's DOM, so hold every pane.
  const hold = holdPtyResizesForPaneSubtrees([document.body])
  return () => {
    // Fit first, or the flush sends the last drag frame's grid and the final one follows.
    window.dispatchEvent(new Event(SYNC_FIT_PANES_EVENT))
    hold.flush()
  }
}

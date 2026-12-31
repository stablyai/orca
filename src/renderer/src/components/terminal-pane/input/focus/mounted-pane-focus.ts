import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import {
  focusPanePreservingOverlays,
  isFocusInsideOrUnclaimed
} from '@/lib/pane-manager/pane-focus/pane-overlay-focus'
import { shouldPreserveEditableFocus } from '../../../../lib/text-input/focus/editable-focus-preservation'

/** Terminals that replaced one on screen: their first claim takes back only a keyboard nobody else holds. */
export const rebuiltManagers = new WeakSet<PaneManager>()

export function focusActivePane(manager: PaneManager): void {
  const rebuilt = rebuiltManagers.delete(manager)
  // Tab rename focuses next frame; queued layout focus must not blur it closed first.
  if (typeof document !== 'undefined' && document.querySelector('[data-tab-rename-input="true"]')) {
    return
  }
  const activeElement = typeof document === 'undefined' ? null : document.activeElement
  if (shouldPreserveEditableFocus(activeElement)) {
    return
  }
  const panes = manager.getPanes()
  if (rebuilt && !panes.some((pane) => isFocusInsideOrUnclaimed(pane.container))) {
    return
  }
  const activePane = manager.getActivePane() ?? panes[0]
  if (activePane) {
    focusPanePreservingOverlays(activePane)
  }
}

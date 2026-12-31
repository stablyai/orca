import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import {
  focusPanePreservingOverlays,
  isFocusInsideOrUnclaimed
} from '@/lib/pane-manager/pane-focus/pane-overlay-focus'
import { isDocumentBodyOrNull } from '@/lib/text-input/ime/terminal-ime-input-context-refresh'
import { shouldPreserveEditableFocus } from '../../../../lib/text-input/focus/editable-focus-preservation'

const rebuiltManagers = new WeakSet<PaneManager>()

/** Whether a mounting terminal takes the keyboard. One rebuilt in place takes back only what nobody else holds. */
export function mountGetsFocus(manager: PaneManager, isActive: boolean, rebuilt: boolean) {
  if (!rebuilt) {
    return isActive
  }
  rebuiltManagers.add(manager)
  return (
    isActive &&
    isDocumentBodyOrNull(document.activeElement, document) &&
    !document.querySelector('[data-tab-rename-input="true"]')
  )
}

export function focusActivePane(manager: PaneManager): void {
  // Tab rename focuses next frame; queued layout focus must not blur it closed first.
  if (typeof document !== 'undefined' && document.querySelector('[data-tab-rename-input="true"]')) {
    return
  }
  const activeElement = typeof document === 'undefined' ? null : document.activeElement
  if (shouldPreserveEditableFocus(activeElement)) {
    return
  }
  const panes = manager.getPanes()
  if (
    rebuiltManagers.delete(manager) &&
    !panes.some((pane) => isFocusInsideOrUnclaimed(pane.container))
  ) {
    return
  }
  const activePane = manager.getActivePane() ?? panes[0]
  if (activePane) {
    focusPanePreservingOverlays(activePane)
  }
}

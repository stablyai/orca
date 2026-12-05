import { useAppStore } from '@/store/index'
import { focusActiveWorkspaceSurface } from '../sidebar/worktree-list/navigation/focus-workspace-surface'

/** Close pressed inside the pane: return its tab and hand the keyboard back to the workspace. */
export function closeSidePaneOnKey(event: KeyboardEvent): boolean {
  const { target } = event
  if (!(target instanceof Element) || target.closest('[data-cross-workspace-pane]') === null) {
    return false
  }
  // Why: the pane terminal's own key handler maps this chord to closing its tab.
  event.stopImmediatePropagation()
  useAppStore.getState().setCrossWorkspacePane(null)
  focusActiveWorkspaceSurface()
  return true
}

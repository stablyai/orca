import type { AppState } from '../../../types'
import { isEditorTabContentType } from '../tabs/editor-tab-content-type'
import { createEditorFocusRequest } from './editor-focus-reveal'

/** Asks the workspace's front editor tab to take the keyboard once it shows; empty for any other tab. */
export function frontEditorFocusRequest(
  state: AppState
): Partial<Pick<AppState, 'pendingEditorFocusRequest'>> {
  const worktreeId = state.activeWorktreeId
  const tab = worktreeId ? state.getActiveTab(worktreeId) : null
  if (!worktreeId || !tab || !isEditorTabContentType(tab.contentType)) {
    return {}
  }
  return {
    pendingEditorFocusRequest: {
      ...createEditorFocusRequest({
        fileId: tab.entityId,
        // A tab can show a file of another workspace.
        worktreeId:
          state.openFiles.find((file) => file.id === tab.entityId)?.worktreeId ?? worktreeId,
        viewStateId: tab.id
      }),
      // What had the keyboard goes with the last view; the floating terminal, for one, keeps it.
      focusedAtOpen: null
    }
  }
}

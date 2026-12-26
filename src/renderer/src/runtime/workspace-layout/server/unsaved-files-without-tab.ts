import type { AppState } from '@/store/types'
import { editorContentIsReferenced } from '@/store/slices/editor/tabs/workspace-editor-files'
import { openWorkspaceEditorItem } from '@/store/slices/editor/tabs/workspace-editor-item'
import { serverLayoutApplyRoute } from './server-layout-apply-routes'

/** Restored files with unsaved text that neither the saved layout nor the server's shows get a tab, once per stream. */
export function createTabsForHiddenUnsavedFiles(
  environmentId: string,
  getState: () => AppState
): (drawnKeys: readonly string[]) => void {
  const checked = new Set<string>()
  return (drawnKeys) => {
    // A workspace the server has no tabs in has no groups yet; it is looked at once a tab opens there.
    const { groupsByWorktree } = getState()
    const first = new Set(
      drawnKeys.filter(
        (key) =>
          !checked.has(key) && groupsByWorktree[key] && serverLayoutApplyRoute(environmentId, key)
      )
    )
    if (first.size === 0) {
      return
    }
    first.forEach((key) => checked.add(key))
    for (const file of getState().openFiles) {
      const state = getState()
      if (
        first.has(file.worktreeId) &&
        file.runtimeEnvironmentId === environmentId &&
        file.mode === 'edit' &&
        file.isDirty &&
        state.editorDrafts[file.id] !== undefined &&
        !editorContentIsReferenced(state, file.id)
      ) {
        openWorkspaceEditorItem(
          getState,
          file.id,
          file.worktreeId,
          file.relativePath,
          'editor',
          false,
          undefined,
          'none'
        )
      }
    }
  }
}

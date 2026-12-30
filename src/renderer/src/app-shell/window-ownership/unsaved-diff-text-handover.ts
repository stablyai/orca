import { canAutoSaveOpenFile } from '@/lib/editor/autosave/editor-autosave'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { useAppStore } from '@/store/index'
import type { Tab } from '#shared/workspace-layout/tab-groups/tab-types'

/** Main keeps the unsaved text of edit tabs only: a moving diff hands its own to one. */
export function handUnsavedDiffTextsToEditTabs(
  workspaceKeys: ReadonlySet<string>,
  isMoving: (tab: Tab) => boolean
): Promise<boolean>[] {
  const { openFiles, unifiedTabsByWorktree } = useAppStore.getState()
  return openFiles.flatMap((file) => {
    if (file.mode !== 'diff' || !file.isDirty || !canAutoSaveOpenFile(file)) {
      return []
    }
    const tab = unifiedTabsByWorktree[file.worktreeId]?.find((entry) => entry.entityId === file.id)
    const isLeaving = workspaceKeys.has(file.worktreeId) && (!tab || isMoving(tab))
    return isLeaving ? [handTextToEditTab(file, tab?.groupId)] : []
  })
}

/** False when the text has no edit tab to go to. */
async function handTextToEditTab(diff: OpenFile, targetGroupId?: string): Promise<boolean> {
  const { filePath, relativePath, worktreeId, language, runtimeEnvironmentId } = diff
  const fileId = await useAppStore
    .getState()
    .openFile(
      { filePath, relativePath, worktreeId, language, runtimeEnvironmentId, mode: 'edit' },
      { targetGroupId, preview: false, selection: 'none', requireShownForResult: true }
    )
  const state = useAppStore.getState()
  const editTab = state.openFiles.find((file) => file.id === fileId)
  const text = state.editorDrafts[diff.id]
  if (text === undefined) {
    return true
  }
  // A CSV preview or read-only tab refuses text.
  if (!editTab || !canAutoSaveOpenFile(editTab)) {
    return false
  }
  if (editTab.isDirty) {
    return state.editorDrafts[editTab.id] === text
  }
  // A save that ended during the open has moved the baseline.
  const liveDiff = state.openFiles.find((file) => file.id === diff.id) ?? diff
  state.setLastKnownDiskSignature(editTab.id, liveDiff.lastKnownDiskSignature)
  state.setEditorDraft(editTab.id, text)
  state.markFileDirty(editTab.id, true)
  state.clearEditorDraft(diff.id)
  state.markFileDirty(diff.id, false)
  return true
}

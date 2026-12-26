// A moved text whose file no tab shows goes to recovery when a frame draws its workspace. No frame does
// that for a workspace without tabs: the server lists no layout or an empty one, as when it left this window.

import { useAppStore } from '@/store/index'
import { movedDraft, unseenMovedText } from '@/store/slices/editor/hydration/moved-project-edits'
import { buildLayoutFrameEditorDraftPatch } from '@/store/workspace-layout/frames/frame-editor-draft-patch'
import { isShownInAnotherWindow } from '../frames/layout-frame-source-holds'
import { isEntityOpenPending } from '../intents/layout-owner-pending-tabs'
import { serverShowsNoTabs } from './awaited-server-frames'

export function strandTextsOfWorkspacesWithoutTabs(): void {
  const state = useAppStore.getState()
  const strandedEditorDrafts = { ...state.strandedEditorDrafts }
  const hidden = new Set<string>()
  for (const file of state.openFiles) {
    const { id, worktreeId, runtimeEnvironmentId } = file
    const text = unseenMovedText(file, state.editorDrafts)
    if (
      text === undefined ||
      !runtimeEnvironmentId ||
      !serverShowsNoTabs(runtimeEnvironmentId, worktreeId) ||
      isShownInAnotherWindow(worktreeId, runtimeEnvironmentId) ||
      state.unifiedTabsByWorktree[worktreeId]?.some(({ entityId }) => entityId === id) ||
      isEntityOpenPending(worktreeId, id)
    ) {
      continue
    }
    hidden.add(id)
    strandedEditorDrafts[worktreeId] = [
      ...(strandedEditorDrafts[worktreeId] ?? []),
      movedDraft(file, text)
    ]
  }
  if (hidden.size === 0) {
    return
  }
  const { files, patch } = buildLayoutFrameEditorDraftPatch({
    state,
    built: { openFiles: [], editorDrafts: {}, strandedEditorDrafts: {} },
    keptFiles: state.openFiles.filter(({ id }) => !hidden.has(id)),
    addedFiles: [],
    droppedFileIds: [...hidden]
  })
  useAppStore.setState({ ...patch, openFiles: files, strandedEditorDrafts })
}

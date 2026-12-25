import { isEditDroppedOnClose } from '@/components/editor/save/flush/edits-dropped-on-close'
import type { AppState } from '@/store/types'
import { pureClientDraftTabKey } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'

/**
 * `ended` collects texts saved or discarded here: the same tab is still open without them, so no move
 * took it. `started` holds those typed into a clean copy, not taken over from main.
 */
export function trackDraftChanges(
  filesBefore: AppState['openFiles'],
  draftsBefore: AppState['editorDrafts'],
  state: Pick<AppState, 'openFiles' | 'editorDrafts' | 'frameEditorDraftsByFileId'>,
  environmentId: string,
  ended: Set<string>,
  started: Set<string>
): void {
  const openBefore = new Set(filesBefore.map((file) => file.id))
  const unsavedBefore = new Set(
    filesBefore.flatMap((file) =>
      file.isDirty && draftsBefore[file.id] !== undefined ? [file.id] : []
    )
  )
  for (const file of state.openFiles) {
    if (file.runtimeEnvironmentId !== environmentId) {
      continue
    }
    const key = pureClientDraftTabKey(file.worktreeId, file.filePath)
    const stillUnsaved =
      file.isDirty && state.editorDrafts[file.id] !== undefined && !isEditDroppedOnClose(file.id)
    if (!stillUnsaved && unsavedBefore.has(file.id)) {
      ended.add(key)
    }
    if (stillUnsaved && !unsavedBefore.has(file.id) && openBefore.has(file.id)) {
      const taken = state.frameEditorDraftsByFileId?.[file.id]?.draft?.dirtyDraftContent
      if (state.editorDrafts[file.id] === taken) {
        started.delete(key)
      } else {
        started.add(key)
      }
    }
  }
}

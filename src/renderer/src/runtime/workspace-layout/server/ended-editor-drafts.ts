import { isEditDroppedOnClose } from '@/components/editor/save/flush/edits-dropped-on-close'
import type { AppState } from '@/store/types'
import { pureClientDraftTabKey } from '../../../../../shared/workspace-session/pure-client-desktop-overlay'

/** Collects texts saved or discarded here: the same tab is still open without them, so no move took it. */
export function trackEndedDrafts(
  filesBefore: AppState['openFiles'],
  draftsBefore: AppState['editorDrafts'],
  state: Pick<AppState, 'openFiles' | 'editorDrafts'>,
  environmentId: string,
  ended: Set<string>
): void {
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
    if (
      file.isDirty &&
      state.editorDrafts[file.id] !== undefined &&
      !isEditDroppedOnClose(file.id)
    ) {
      ended.delete(key)
    } else if (unsavedBefore.has(file.id)) {
      ended.add(key)
    }
  }
}

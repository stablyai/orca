import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '#shared/execution-host/execution-host'
import { isPlainRecord } from '#shared/validation/plain-record'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { currentUnsavedText } from '@/components/editor/save/flush/removal-unsaved-editor-files'
import { windowAcknowledgedSessionEntries } from '@/lib/workspace/persistence/workspace-session-acknowledged-entries'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { AppState } from '@/store/types'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { filesWithUnsavedEdits } from './edits-dropped-on-close'

/** Texts seen in the saved session; the final snapshot makes the window forget what main holds. */
const savedTextByFileId = new Map<string, string>()

/** Files a closing window must still ask about. A kept worktree's can't be saved, so not when the session brings the text back. */
export function filesToAskAboutOnClose(state: AppState): OpenFile[] {
  return filesWithUnsavedEdits(state).filter(
    (file) => !isKeptOnlyHere(state, file.worktreeId) || !isInSavedSession(state, file)
  )
}

/** Another host's workspace can have the same id, and its files can be saved. */
export function isKeptOnlyHere(state: AppState, worktreeId: string): boolean {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const listing = selectDetectedWorktreesByRepo(state)[repoId]
  const listed = [...(listing?.worktrees ?? []), ...(selectWorktreesByRepo(state)[repoId] ?? [])]
  return (
    listing?.keptWorktreeIdsByHost?.[LOCAL_EXECUTION_HOST_ID]?.includes(worktreeId) === true &&
    !listed.some((worktree) => worktree.id === worktreeId) &&
    state.repos.every(
      (repo) => repo.id !== repoId || getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID
    )
  )
}

/** Whether main holds this open file's current unsaved text. */
export function isInSavedSession(state: AppState, file: OpenFile): boolean {
  // A browser's session holds no texts, a paired server's text is not in this one, and only edit tabs are saved.
  if (file.mode !== 'edit' || file.runtimeEnvironmentId || isWebClientLocation()) {
    return false
  }
  const text = currentUnsavedText(state, file)
  if (text === undefined) {
    return false
  }
  const saved = windowAcknowledgedSessionEntries.acknowledgedField(
    LOCAL_EXECUTION_HOST_ID,
    'openFilesByWorktree'
  )
  if (saved === undefined) {
    return savedTextByFileId.get(file.id) === text
  }
  const files = isPlainRecord(saved) ? saved[file.worktreeId] : undefined
  const isSaved =
    Array.isArray(files) &&
    !windowAcknowledgedSessionEntries.isUnkept(
      'openFilesByWorktree',
      LOCAL_EXECUTION_HOST_ID,
      file.worktreeId
    ) &&
    files.some(
      (entry) =>
        isPlainRecord(entry) &&
        entry.filePath === file.filePath &&
        !entry.runtimeEnvironmentId &&
        entry.dirtyDraftContent === text
    )
  if (isSaved) {
    savedTextByFileId.set(file.id, text)
  } else {
    savedTextByFileId.delete(file.id)
  }
  return isSaved
}

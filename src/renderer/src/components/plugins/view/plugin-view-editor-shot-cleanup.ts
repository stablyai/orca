import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { isEditorModelDirty } from '@/components/editor/save/queue/editor-save-disk-precondition'
import { flushEditorFrames } from '@/store/slices/editor/buffers/editor-pending-flush'
import { useAppStore } from '@/store'
import { getKnownRepoWorktreeIds } from '@/store/repos/repo-worktree-ids'

export type EditorShotCleanup = {
  /** Null until the file has opened. */
  fileId: string | null
  /** The shot opened the tab and nothing was meant to stay, so closing it leaves the window as it
   *  found it. False for `--act --in-place`, whose unsaved edits live in the tab. */
  openedByShot: boolean
  /** The file is a temporary copy, so its project goes whatever else is open there. */
  scratch: boolean
  worktreeId: string
  /** The project this shot added for the file's folder, removed once nothing else is open there. */
  temporaryRepoId: string | null
  previousWorktreeId: string | null
}

// Per capture: overlapping shots each undo only their own changes.
const pending = new Map<string, EditorShotCleanup>()

/** Remembers what editor capture `captureId` changed, for its `end-capture` to undo. The caller
 *  fills in the file once it opens, so a shot that fails before then is undone too. */
export function planEditorShotCleanup(captureId: string, cleanup: EditorShotCleanup): void {
  pending.set(captureId, cleanup)
}

/** Whether the project shows anything but the tab the shot just closed. */
function projectInUse(repoId: string, shotWorktreeId: string, closedFileId: string | null) {
  const state = useAppStore.getState()
  return getKnownRepoWorktreeIds(state, repoId, LOCAL_EXECUTION_HOST_ID).some(
    (id) =>
      id !== shotWorktreeId ||
      (state.tabsByWorktree[id]?.length ?? 0) > 0 ||
      state.unifiedTabsByWorktree[id]?.some((tab) => tab.entityId !== closedFileId) ||
      state.openFiles.some((file) => file.worktreeId === id && file.id !== closedFileId)
  )
}

/** Whether the file has unsaved edits, or an editor that did not hand over what it holds. */
async function hasUnsavedEdits(fileId: string): Promise<boolean> {
  const flushed = await flushEditorFrames(useAppStore.getState(), fileId)
  const state = useAppStore.getState()
  const file = state.openFiles.find((open) => open.id === fileId)
  return !flushed || (file !== undefined && isEditorModelDirty(state, file))
}

/** Closes the tab the shot opened and removes the project it added; the author's file is never
 *  written, since only a copy ever takes `--act` input unless the caller asked for in-place. */
export async function runEditorShotCleanup(captureId: string | undefined): Promise<void> {
  const cleanup = captureId === undefined ? undefined : pending.get(captureId)
  if (captureId === undefined || !cleanup) {
    return
  }
  const { fileId, openedByShot, scratch, worktreeId } = cleanup
  // Edits a person made during the shot keep their tab, and so the project.
  const keepsEdits = openedByShot && !scratch && fileId ? await hasUnsavedEdits(fileId) : false
  // Why after the wait: until then an overlapping shot can still hand its project to this one.
  if (!pending.delete(captureId)) {
    return
  }
  const { temporaryRepoId } = cleanup
  const closes = openedByShot || (scratch && temporaryRepoId !== null)
  const closedFileId = closes && !keepsEdits ? fileId : null
  const state = useAppStore.getState()
  if (closedFileId) {
    // Why the store's close: a copy's acted buffer is thrown away with the copy, never prompted.
    state.closeFile(closedFileId)
  }
  if (temporaryRepoId) {
    const overlapping = scratch
      ? undefined
      : [...pending.values()].find((other) => other.worktreeId === worktreeId)
    if (overlapping) {
      // The last shot in the folder removes its project.
      overlapping.temporaryRepoId = temporaryRepoId
    } else if (scratch || !projectInUse(temporaryRepoId, worktreeId, closedFileId)) {
      await state.removeProject(temporaryRepoId, {
        hostId: LOCAL_EXECUTION_HOST_ID,
        errorFeedback: 'silent',
        automaticCleanup: true
      })
    }
  }
  const { previousWorktreeId } = cleanup
  const now = useAppStore.getState()
  if (
    previousWorktreeId &&
    now.activeWorktreeId !== previousWorktreeId &&
    now.getKnownWorktreeById(previousWorktreeId)
  ) {
    runAsAutomaticWorkspaceOpen(() =>
      activateAndRevealWorktree(previousWorktreeId, { providesInitialSurface: true })
    )
  }
}

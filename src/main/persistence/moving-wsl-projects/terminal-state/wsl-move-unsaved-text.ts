/** Unsaved editor text a window saves while a move keeps the rest of the stored session as it is. */
import { editorFileKey } from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { WslMoveUnsavedFile } from '../../../../shared/wsl-move/wsl-move-typing-lock'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'

type OpenFiles = NonNullable<WorkspaceSessionState['openFilesByWorktree']>

/** `all`: new text goes in, a saved file's old text goes out. `new`: text only ever goes in. */
export type UnsavedTextTaken = 'all' | 'new' | 'none'

/** A file `written` no longer lists keeps its text: absence proves neither a save nor a discard. */
function filesWithUnsavedText(
  kept: readonly PersistedOpenFile[],
  written: readonly PersistedOpenFile[],
  taken: UnsavedTextTaken
): PersistedOpenFile[] {
  const writtenByKey = new Map(written.map((file) => [editorFileKey(file), file]))
  return kept.map((held) => {
    const file = writtenByKey.get(editorFileKey(held))
    if (!file || (taken === 'new' && file.dirtyDraftContent === undefined)) {
      return held
    }
    const { dirtyDraftContent: _text, lastKnownDiskSignature: _base, ...row } = held
    return {
      ...row,
      ...(file.dirtyDraftContent !== undefined
        ? { dirtyDraftContent: file.dirtyDraftContent }
        : {}),
      ...(file.lastKnownDiskSignature !== undefined
        ? { lastKnownDiskSignature: file.lastKnownDiskSignature }
        : {})
    }
  })
}

/** `kept`'s open files, with the unsaved text `written` has for them. */
export function openFilesWithUnsavedText(
  kept: OpenFiles | undefined,
  written: OpenFiles | undefined,
  takenFor: (workspaceId: string) => UnsavedTextTaken = () => 'all'
): OpenFiles {
  return Object.fromEntries(
    Object.entries(kept ?? {}).map(([workspaceId, files]) => {
      const taken = takenFor(workspaceId)
      const saved = taken === 'none' ? undefined : written?.[workspaceId]
      return [workspaceId, saved ? filesWithUnsavedText(files, saved, taken) : files]
    })
  )
}

/** Whether the stored session holds this file's unsaved text. */
export function holdsUnsavedText(
  session: Pick<WorkspaceSessionState, 'openFilesByWorktree'>,
  { worktreeId, fileKey }: Pick<WslMoveUnsavedFile, 'worktreeId' | 'fileKey'>
): boolean {
  return (session.openFilesByWorktree?.[worktreeId] ?? []).some(
    (file) => file.dirtyDraftContent !== undefined && editorFileKey(file) === fileKey
  )
}

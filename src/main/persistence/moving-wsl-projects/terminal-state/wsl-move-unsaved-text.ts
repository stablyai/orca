/** Unsaved editor text a window saves while a move keeps the rest of the stored session as it is. */
import {
  omitStoredFields,
  pickStoredFields
} from '#shared/workspace-layout/persistence/stored-record-fields'
import { EDITOR_DRAFT_FIELDS } from '#shared/workspace-layout/persistence/workspace-layout-beside'
import { holdsUnsavedText as fileHoldsUnsavedText } from '#shared/workspace-session/repeated-editor-files'
import { editorFileKey } from '#shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { WslMoveUnsavedFile } from '#shared/wsl-move/wsl-move-typing-lock'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'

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
    if (!file || (taken === 'new' && !fileHoldsUnsavedText(file))) {
      return held
    }
    return {
      ...omitStoredFields(held, EDITOR_DRAFT_FIELDS),
      ...pickStoredFields(file, EDITOR_DRAFT_FIELDS)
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

/**
 * The texts, from any window, a reload would not bring back. A save has one place per file, so two
 * texts of one file never both survive. Without `session`, only what the windows say.
 */
export function unsavedFilesReloadLoses(
  files: readonly WslMoveUnsavedFile[],
  session?: Pick<WorkspaceSessionState, 'openFilesByWorktree'>
): WslMoveUnsavedFile[] {
  const freeDrafts = new Map<string, Map<string, string>>()
  const claimed = new Set<string>()
  return files.filter(({ worktreeId, fileKey, inSession, onHost, text }) => {
    let drafts = freeDrafts.get(worktreeId)
    if (session && !onHost && !drafts) {
      drafts = new Map(
        (session.openFilesByWorktree?.[worktreeId] ?? []).flatMap((row) =>
          row.dirtyDraftContent === undefined ? [] : [[editorFileKey(row), row.dirtyDraftContent]]
        )
      )
      freeDrafts.set(worktreeId, drafts)
    }
    const claim = JSON.stringify([worktreeId, fileKey])
    const draft = drafts?.get(fileKey)
    const kept =
      onHost || !drafts || (draft !== undefined && (text === undefined || draft === text))
    const free = !claimed.has(claim) && kept
    claimed.add(claim)
    return !inSession || !free
  })
}

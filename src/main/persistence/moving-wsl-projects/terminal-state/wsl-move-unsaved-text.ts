/** Unsaved editor text a window saves while a move keeps the rest of the stored session as it is. */
import {
  omitStoredFields,
  pickStoredFields
} from '#shared/workspace-layout/persistence/stored-record-fields'
import { EDITOR_DRAFT_FIELDS } from '#shared/workspace-layout/persistence/workspace-layout-beside'
import { holdsUnsavedText as fileHoldsUnsavedText } from '#shared/workspace-session/repeated-editor-files'
import { editorFileKey } from '#shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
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

type ReloadSession = Pick<WorkspaceSessionState, 'openFilesByWorktree'>

let readReloadSession: (hostId?: ExecutionHostId) => ReloadSession | undefined = () => undefined

/** What a window's next page reads: a host's session, or without one this computer's. */
export function setWslMoveReloadSessions(read: typeof readReloadSession): void {
  readReloadSession = read
}

/** The files whose text no save carries, or of which main does not hold this very text. */
export function unsavedFilesNotKept(files: readonly WslMoveUnsavedFile[]): WslMoveUnsavedFile[] {
  const sessions = new Map<ExecutionHostId | undefined, ReloadSession | undefined>()
  const textsByWorktree = new Map<string, ReadonlyMap<string, string | undefined>>()
  const heldText = ({ hostId, worktreeId, fileKey }: WslMoveUnsavedFile): string | undefined => {
    const key = `${hostId ?? ''}\0${worktreeId}`
    let texts = textsByWorktree.get(key)
    if (!texts) {
      if (!sessions.has(hostId)) {
        sessions.set(hostId, readReloadSession(hostId))
      }
      const rows = sessions.get(hostId)?.openFilesByWorktree?.[worktreeId] ?? []
      texts = new Map(rows.map((row) => [editorFileKey(row), row.dirtyDraftContent]))
      textsByWorktree.set(key, texts)
    }
    return texts.get(fileKey)
  }
  return files.filter(
    (file) => !file.inSession || (file.text !== undefined && heldText(file) !== file.text)
  )
}

/**
 * The texts, from any window, a reload would not bring back. A session has one place per file, so
 * two texts of one file never both survive.
 */
export function unsavedFilesReloadLoses(
  files: readonly WslMoveUnsavedFile[]
): WslMoveUnsavedFile[] {
  const lost = new Set(unsavedFilesNotKept(files))
  const claimed = new Set<string>()
  return files.filter((file) => {
    const claim = `${file.worktreeId}\0${file.fileKey}`
    const isRepeated = claimed.has(claim)
    claimed.add(claim)
    return isRepeated || lost.has(file)
  })
}

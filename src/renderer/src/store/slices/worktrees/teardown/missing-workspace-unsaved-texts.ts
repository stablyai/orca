import {
  currentUnsavedText,
  lastViewUnsavedFiles
} from '@/lib/editor/unsaved-files/removal-unsaved-editor-files'
import { windowAcknowledgedSessionEntries } from '@/lib/workspace/persistence/workspace-session-acknowledged-entries'
import { isSameUnsavedText } from '@/lib/workspace/persistence/stranded-editor-drafts'
import { getRepoExecutionHostId, parseExecutionHostId } from '#shared/execution-host/execution-host'
import { isPlainRecord } from '#shared/validation/plain-record'
import { isFolderRepo } from '#shared/repository/repo-kind'
import type { PersistedOpenFile } from '#shared/workspace-session/workspace-session-state-types'
import { getRepoIdFromWorktreeId } from '#shared/worktree/id'
import type { AppState } from '../../../types'
import type { OpenFile } from '../../editor/types/open-file'
import { movedDraft } from '../../editor/hydration/moved-project-edits'
import { collectHostTwinPurgeScopes } from './purge/host-twin-purge-scopes'
import { noteTextTooLargeToKeep } from './removed-workspace-unsaved-files'

/** Characters of missing workspaces' texts a window keeps in its saved session. */
const MISSING_WORKSPACE_TEXT_LIMIT = 16 * 1024 * 1024

const offeredInNotice = new WeakSet<object>()

/** A notice of this run already offers the text, so only its own workspace may take it before the next start. */
export function isOfferedInNotice(draft: object): boolean {
  return offeredInNotice.has(draft)
}

/** Main's frame dropped these before this window listed them again, so the catalog here still names them. */
const droppedBeforeListing = new Set<string>()

export function noteDroppedBeforeListing(workspaceIds: readonly string[]): void {
  workspaceIds.forEach((id) => droppedBeforeListing.add(id))
}

/** Whether a text may go back to its listed workspace: not on a listing older than main's drop. */
export function awaitsListing(workspaceId: string, draft: object): boolean {
  return offeredInNotice.has(draft) && droppedBeforeListing.has(workspaceId)
}

const renamedBeforeListing = new Set<string>()

/** The rename reaches this window before the listing that names the new id. */
export function awaitRenamedListing(workspaceId: string): void {
  renamedBeforeListing.add(workspaceId)
}

/** Whether an unlisted workspace is only a renamed one no listing has named yet. */
export function awaitsRenamedListing(workspaceId: string): boolean {
  return renamedBeforeListing.has(workspaceId)
}

/** The project was listed; true when texts waited for that. */
export function settleDroppedBeforeListing(repoId: string): boolean {
  const listed = [...droppedBeforeListing].filter((id) => getRepoIdFromWorktreeId(id) === repoId)
  listed.forEach((id) => droppedBeforeListing.delete(id))
  return listed.length > 0
}

/** Only main's own git projects; an id two hosts share names no single saved session. */
function isKeptWhenMissing(s: AppState, workspaceId: string): boolean {
  const repoId = getRepoIdFromWorktreeId(workspaceId)
  const [repo, twin] = s.repos.filter((candidate) => candidate.id === repoId)
  return (
    repo !== undefined &&
    twin === undefined &&
    !isFolderRepo(repo) &&
    parseExecutionHostId(getRepoExecutionHostId(repo))?.kind !== 'runtime' &&
    collectHostTwinPurgeScopes(s, [{ id: workspaceId, hostId: getRepoExecutionHostId(repo) }])
      .size === 0
  )
}

/** A scan left these workspaces out, which proves no removal: saves carry their unsaved texts until recovered. */
export function strandMissingWorkspaceTexts(
  s: AppState,
  workspaceIds: readonly string[],
  closes: (file: OpenFile) => boolean = () => true
): Partial<Pick<AppState, 'strandedEditorDrafts'>> {
  const missing = new Set(workspaceIds.filter((id) => isKeptWhenMissing(s, id)))
  const closing = s.openFiles
    .filter((file) => missing.has(file.worktreeId) && closes(file))
    .map(({ id }) => id)
  if (closing.length === 0) {
    return {}
  }
  const stranded = { ...s.strandedEditorDrafts }
  let size = Object.values(stranded)
    .flat()
    .reduce((sum, draft) => sum + (draft.workspaceMissing ? textLength(draft) : 0), 0)
  for (const file of lastViewUnsavedFiles(s, new Set(closing))) {
    const content = currentUnsavedText(s, file)
    if (content === undefined || file.runtimeEnvironmentId) {
      continue
    }
    const draft: PersistedOpenFile = { ...movedDraft(file, content), workspaceMissing: true }
    const held = stranded[file.worktreeId] ?? []
    if (held.some((other) => isSameUnsavedText(other, draft))) {
      continue
    }
    if (
      size + textLength(draft) > MISSING_WORKSPACE_TEXT_LIMIT &&
      isKnownUnsaved(s, file.worktreeId, file.filePath)
    ) {
      noteTextTooLargeToKeep(file.id)
      continue
    }
    size += textLength(draft)
    offeredInNotice.add(draft)
    stranded[file.worktreeId] = [...held, draft]
  }
  return { strandedEditorDrafts: stranded }
}

/** A paired server's texts are that server's to keep. */
export function unsavedTextsOfWorkspaces(
  s: AppState,
  workspaceIds: ReadonlySet<string>
): PersistedOpenFile[] {
  const fileIds = s.openFiles.flatMap((file) =>
    workspaceIds.has(file.worktreeId) && !file.runtimeEnvironmentId ? [file.id] : []
  )
  return lastViewUnsavedFiles(s, new Set(fileIds)).flatMap((file) => {
    const content = currentUnsavedText(s, file)
    return content === undefined ? [] : [movedDraft(file, content)]
  })
}

/** Whether the saved session is known to hold no text of the file; refusing a saved one would delete it. */
function isKnownUnsaved(s: AppState, workspaceId: string, filePath: string): boolean {
  const repo = s.repos.find(({ id }) => id === getRepoIdFromWorktreeId(workspaceId))
  const saved =
    repo &&
    windowAcknowledgedSessionEntries.acknowledgedField(
      getRepoExecutionHostId(repo),
      'openFilesByWorktree'
    )
  return (
    isPlainRecord(saved) &&
    Array.isArray(saved[workspaceId]) &&
    !saved[workspaceId].some(
      (file) =>
        isPlainRecord(file) && file.filePath === filePath && file.dirtyDraftContent !== undefined
    )
  )
}

const textLength = (draft: PersistedOpenFile): number => draft.dirtyDraftContent?.length ?? 0

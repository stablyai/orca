import {
  foldRepeatedEditorFiles,
  holdsUnsavedText,
  unsavedDraftFiles
} from '#shared/workspace-session/repeated-editor-files'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import { ownedEditorFileId } from '#shared/workspace-session/workspace-session-pane-ownership'
import { isFloatingWorkspaceId } from '#shared/workspace/identity/floating-workspace-worktree'

/** Saved drafts no tab restored (workspace gone while Orca was closed, or another text for an open file), by owner key; saves carry them until recovered. */
export type StrandedEditorDrafts = Record<string, PersistedOpenFile[]>

/** An editor tab names its file by the bare path or by an id whose last part is the path. */
const isEditorEntityOfFile = (
  entityId: string,
  { filePath, worktreeId, runtimeEnvironmentId }: PersistedOpenFile
): boolean =>
  // This computer's floating tab can show the same path as a server's floating text.
  isFloatingWorkspaceId(worktreeId) && runtimeEnvironmentId
    ? entityId === ownedEditorFileId(filePath, worktreeId, runtimeEnvironmentId)
    : entityId === filePath ||
      entityId.endsWith(`:${filePath}`) ||
      entityId.endsWith(`:${encodeURIComponent(filePath)}`)

/**
 * A moved file no tab on its host shows would stay open but hidden, so its unsaved text is stranded
 * for recovery. Only a move's: a saved layout can be older than the drafts beside it. No `tabs`: the
 * layout does not list the workspace yet, which says nothing about its files, unless it went missing.
 */
export function restorableEditorFiles(
  files: PersistedOpenFile[],
  tabs: readonly { entityId: string }[] | undefined
): { restoredFiles: PersistedOpenFile[]; drafts: PersistedOpenFile[] } {
  const folded = foldRepeatedEditorFiles(files)
  const isHidden = (file: PersistedOpenFile): boolean =>
    (tabs !== undefined || file.workspaceMissing === true) &&
    file.fromProjectMove === true &&
    holdsUnsavedText(file) &&
    !tabs?.some(({ entityId }) => isEditorEntityOfFile(entityId, file))
  return {
    restoredFiles: folded.filter((file) => !isHidden(file)),
    drafts: folded.flatMap((file) =>
      isHidden(file) ? unsavedDraftFiles([file]) : (file.strandedDrafts ?? [])
    )
  }
}

export function withoutDraftsOfWorkspaces(
  stranded: StrandedEditorDrafts,
  workspaceKeys: ReadonlySet<string>
): StrandedEditorDrafts {
  return Object.fromEntries(Object.entries(stranded).filter(([key]) => !workspaceKeys.has(key)))
}

/** Moves a renamed workspace's drafts, which would otherwise open in another workspace. */
export function withRenamedDraftOwner(
  stranded: StrandedEditorDrafts,
  oldKey: string,
  newKey: string,
  moves: (draft: PersistedOpenFile) => boolean = () => true
): StrandedEditorDrafts {
  const moved = stranded?.[oldKey]?.filter(moves) ?? []
  if (moved.length === 0) {
    return stranded
  }
  const { [oldKey]: held = [], ...next } = stranded
  const kept = held.filter((draft) => !moved.includes(draft))
  return {
    ...next,
    ...(kept.length > 0 ? { [oldKey]: kept } : {}),
    [newKey]: [...(next[newKey] ?? []), ...moved.map((draft) => ({ ...draft, worktreeId: newKey }))]
  }
}

/** The texts kept while these workspaces were missing. */
export function textsOfRemovedWorkspaces(
  stranded: StrandedEditorDrafts,
  isRemoved: (workspaceKey: string) => boolean
): PersistedOpenFile[] {
  return Object.entries(stranded).flatMap(([key, drafts]) =>
    isRemoved(key) ? drafts.filter((draft) => draft.workspaceMissing === true) : []
  )
}

/** The user removed these workspaces: the texts kept while they were missing go with them. */
export function withoutTextsOfRemovedWorkspaces(
  stranded: StrandedEditorDrafts,
  isRemoved: (workspaceKey: string) => boolean
): StrandedEditorDrafts {
  return withoutRecoveredStrandedDrafts(
    stranded,
    new Set(textsOfRemovedWorkspaces(stranded, isRemoved))
  )
}

/** `stranded` with these workspaces' drafts as saved now: another window may have recovered some. */
export function withSavedStrandedDrafts(
  stranded: StrandedEditorDrafts,
  workspaceKeys: readonly string[],
  session: Pick<WorkspaceSessionState, 'openFilesByWorktree' | 'unifiedTabs'>
): StrandedEditorDrafts {
  const next = withoutDraftsOfWorkspaces(stranded, new Set(workspaceKeys))
  for (const key of workspaceKeys) {
    const files = session.openFilesByWorktree?.[key] ?? []
    const { restoredFiles, drafts } = restorableEditorFiles(files, session.unifiedTabs?.[key])
    // A waiting text with no other record of its file is saved as that file's own text.
    const isWaiting = ({ filePath, dirtyDraftContent }: PersistedOpenFile): boolean =>
      stranded[key]?.some(
        (held) => held.filePath === filePath && held.dirtyDraftContent === dirtyDraftContent
      ) ?? false
    for (const { strandedDrafts: _listed, ...file } of restoredFiles) {
      if (file.dirtyDraftContent !== undefined && isWaiting(file)) {
        drafts.push(file)
      }
    }
    if (drafts.length > 0) {
      next[key] = drafts
    }
  }
  return next
}

/** A live tab's own draft wins; a clean live tab yields to the stranded draft the user never saw. */
export function withStrandedEditorDrafts(
  byWorktree: Record<string, PersistedOpenFile[]>,
  stranded: StrandedEditorDrafts
): Record<string, PersistedOpenFile[]> {
  for (const [ownerKey, drafts] of Object.entries(stranded)) {
    byWorktree[ownerKey] = foldRepeatedEditorFiles([...(byWorktree[ownerKey] ?? []), ...drafts])
  }
  return byWorktree
}

export function isSameUnsavedText(a: PersistedOpenFile, b: PersistedOpenFile): boolean {
  return (
    a.worktreeId === b.worktreeId &&
    a.filePath === b.filePath &&
    a.dirtyDraftContent === b.dirtyDraftContent
  )
}

/** `isSameUnsavedText` for a draft of the same host. */
export function holdsText(texts: ReadonlySet<PersistedOpenFile>, file: PersistedOpenFile): boolean {
  return (
    texts.has(file) ||
    [...texts].some(
      (text) =>
        (text.runtimeEnvironmentId ?? undefined) === (file.runtimeEnvironmentId ?? undefined) &&
        isSameUnsavedText(text, file)
    )
  )
}

/** Drops drafts whose text a recovered tab now holds, also one read anew meanwhile. */
export function withoutRecoveredStrandedDrafts(
  stranded: StrandedEditorDrafts,
  recovered: ReadonlySet<PersistedOpenFile>
): StrandedEditorDrafts {
  if (recovered.size === 0) {
    return stranded
  }
  const next: StrandedEditorDrafts = {}
  for (const [ownerKey, drafts] of Object.entries(stranded)) {
    const kept = drafts.filter((file) => !holdsText(recovered, file))
    if (kept.length > 0) {
      next[ownerKey] = kept.length === drafts.length ? drafts : kept
    }
  }
  return next
}

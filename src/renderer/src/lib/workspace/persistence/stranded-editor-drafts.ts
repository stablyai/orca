import {
  foldRepeatedEditorFiles,
  holdsUnsavedText,
  unsavedDraftFiles
} from '../../../../../shared/workspace-session/repeated-editor-files'
import type { PersistedOpenFile } from '../../../../../shared/workspace-session/workspace-session-state-types'

/** Saved drafts no tab restored (workspace gone while Orca was closed, or another text for an open file), by owner key; saves carry them until recovered. */
export type StrandedEditorDrafts = Record<string, PersistedOpenFile[]>

/** An editor tab names its file by the bare path or by an id whose last part is the path. */
const isEditorEntityOfPath = (entityId: string, filePath: string): boolean =>
  entityId === filePath ||
  entityId.endsWith(`:${filePath}`) ||
  entityId.endsWith(`:${encodeURIComponent(filePath)}`)

/**
 * A paired server's layout names every tab, so an unsaved file of its own that no tab there shows
 * would stay open but hidden: its text is stranded instead, for recovery. No `tabs`: the layout does
 * not list the workspace yet, which says nothing about its files.
 */
export function restorableEditorFiles(
  files: PersistedOpenFile[],
  tabs: readonly { entityId: string }[] | undefined
): { restoredFiles: PersistedOpenFile[]; drafts: PersistedOpenFile[] } {
  const folded = foldRepeatedEditorFiles(files)
  const isHidden = (file: PersistedOpenFile): boolean =>
    tabs !== undefined &&
    Boolean(file.runtimeEnvironmentId) &&
    holdsUnsavedText(file) &&
    !tabs.some(({ entityId }) => isEditorEntityOfPath(entityId, file.filePath))
  return {
    restoredFiles: folded.filter((file) => !isHidden(file)),
    drafts: folded.flatMap((file) =>
      isHidden(file) ? unsavedDraftFiles([file]) : (file.strandedDrafts ?? [])
    )
  }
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

/** Drops drafts whose text a recovered tab now holds. */
export function withoutRecoveredStrandedDrafts(
  stranded: StrandedEditorDrafts,
  recovered: ReadonlySet<PersistedOpenFile>
): StrandedEditorDrafts {
  if (recovered.size === 0) {
    return stranded
  }
  const next: StrandedEditorDrafts = {}
  for (const [ownerKey, drafts] of Object.entries(stranded)) {
    const kept = drafts.filter((file) => !recovered.has(file))
    if (kept.length > 0) {
      next[ownerKey] = kept.length === drafts.length ? drafts : kept
    }
  }
  return next
}

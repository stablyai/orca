import { foldRepeatedEditorFiles } from '../../../../../shared/workspace-session/repeated-editor-files'
import type { PersistedOpenFile } from '../../../../../shared/workspace-session/workspace-session-state-types'

/** Saved drafts no tab restored (workspace gone while Orca was closed, or another text for an open file), by owner key; saves carry them until recovered. */
export type StrandedEditorDrafts = Record<string, PersistedOpenFile[]>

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

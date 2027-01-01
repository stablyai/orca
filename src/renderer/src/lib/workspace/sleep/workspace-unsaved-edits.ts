import { worktreeIdentityKey } from '#shared/worktree/id'
import type { AppState } from '@/store/types'

let readUnsavedCombinedDiffWorktreeIds: (() => Iterable<string>) | null = null

/** Registered lazily by the combined-diff cache on first claim to avoid sidebar -> editor cycles. */
export function registerUnsavedCombinedDiffWorktreeIdsReader(reader: () => Iterable<string>): void {
  readUnsavedCombinedDiffWorktreeIds = reader
}

/** Whether this renderer window holds unsaved open-file, draft, or combined-diff edits for `worktreeId`. */
export function hasWorkspaceOpenFileUnsavedEdits(
  state: Pick<AppState, 'openFiles' | 'editorDrafts'>,
  worktreeId: string
): boolean {
  const targetKey = worktreeIdentityKey(worktreeId)
  const hasOpenUnsaved = (state.openFiles ?? []).some(
    (file) =>
      Boolean(file.worktreeId) &&
      worktreeIdentityKey(file.worktreeId) === targetKey &&
      (file.isDirty || state.editorDrafts?.[file.id] !== undefined)
  )
  if (hasOpenUnsaved) {
    return true
  }
  if (!readUnsavedCombinedDiffWorktreeIds) {
    return false
  }
  for (const id of readUnsavedCombinedDiffWorktreeIds()) {
    if (worktreeIdentityKey(id) === targetKey) {
      return true
    }
  }
  return false
}

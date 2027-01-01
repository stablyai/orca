import { worktreeIdentityKey } from '#shared/worktree/id'
import type { AppState } from '@/store/types'

let readUnsavedCombinedDiffWorktreeIds: (() => Iterable<string>) | null = null
const unsavedCombinedDiffListeners = new Set<() => void>()
let lastCombinedDiffDirtySignature = '[]'
let combinedDiffDirtyVersion = 0

function readSortedCombinedDiffWorktreeIds(): string[] {
  if (!readUnsavedCombinedDiffWorktreeIds) {
    return []
  }
  const unique = new Set<string>()
  for (const id of readUnsavedCombinedDiffWorktreeIds()) {
    if (id) {
      unique.add(id)
    }
  }
  return [...unique].sort()
}

/** Registered lazily by the combined-diff cache on first claim to avoid sidebar/runtime -> editor cycles. */
export function registerUnsavedCombinedDiffWorktreeIdsReader(reader: () => Iterable<string>): void {
  readUnsavedCombinedDiffWorktreeIds = reader
  notifyUnsavedCombinedDiffWorktreeIdsChanged()
}

/** Returns sorted unique non-empty worktree IDs holding unsaved combined-diff edits in this window. */
export function listUnsavedCombinedDiffWorktreeIds(): readonly string[] {
  return readSortedCombinedDiffWorktreeIds()
}

/** Monotonic token bumped only when the set of dirty combined-diff worktree IDs changes. */
export function getUnsavedCombinedDiffWorktreeIdsVersion(): number {
  return combinedDiffDirtyVersion
}

/** Subscribes to changes in the set of worktree IDs holding unsaved combined-diff edits. */
export function subscribeUnsavedCombinedDiffWorktreeIds(listener: () => void): () => void {
  unsavedCombinedDiffListeners.add(listener)
  return () => {
    unsavedCombinedDiffListeners.delete(listener)
  }
}

/** Notifies subscribers only when the sorted unique set of dirty combined-diff worktree IDs changes. */
export function notifyUnsavedCombinedDiffWorktreeIdsChanged(): void {
  const nextSignature = JSON.stringify(readSortedCombinedDiffWorktreeIds())
  if (nextSignature === lastCombinedDiffDirtySignature) {
    return
  }
  lastCombinedDiffDirtySignature = nextSignature
  combinedDiffDirtyVersion += 1
  for (const listener of unsavedCombinedDiffListeners) {
    listener()
  }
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
  for (const id of readSortedCombinedDiffWorktreeIds()) {
    if (worktreeIdentityKey(id) === targetKey) {
      return true
    }
  }
  return false
}

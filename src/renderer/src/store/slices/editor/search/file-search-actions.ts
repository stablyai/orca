import { shallow } from '@/store/shallow'
import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { EditorSlice } from '../types/editor-slice'
import type { FileSearchWorktreeState } from '../types/file-search-worktree-state'
import { defaultFileSearchState } from './file-search-state'

const MAX_FILE_SEARCH_RESULTS_WORKTREES = 16

// Drop only heavy derived search results on oldest background worktrees; keep user-authored queries/options intact.
function trimBackgroundFileSearchResults(
  record: Record<string, FileSearchWorktreeState>,
  worktreeId: string,
  activeWorktreeId?: string | null
): Record<string, FileSearchWorktreeState> {
  const populatedKeys: string[] = []
  for (const [key, value] of Object.entries(record)) {
    if (value.results !== null) {
      populatedKeys.push(key)
    }
  }
  let excess = populatedKeys.length - MAX_FILE_SEARCH_RESULTS_WORKTREES
  if (excess <= 0) {
    return record
  }
  const next = { ...record }
  for (const key of populatedKeys) {
    if (excess <= 0) {
      break
    }
    // The active worktree's floating explorer shares its visibility, under its own key.
    if (
      key === worktreeId ||
      key === activeWorktreeId ||
      (activeWorktreeId !== null &&
        activeWorktreeId !== undefined &&
        key === `${activeWorktreeId}::floating-explorer`)
    ) {
      continue
    }
    const entry = next[key]
    if (entry && entry.results !== null) {
      next[key] = { ...entry, results: null, resultOwner: null }
      excess -= 1
    }
  }
  return next
}

export function createFileSearchActions(
  set: EditorSet,
  _get: EditorGet
): Pick<
  EditorSlice,
  | 'fileSearchStateByWorktree'
  | 'updateFileSearchState'
  | 'consumeFileSearchSeedRequest'
  | 'consumeFileSearchFocusRequest'
  | 'toggleFileSearchCollapsedFile'
  | 'clearFileSearch'
> {
  return {
    fileSearchStateByWorktree: {},
    updateFileSearchState: (worktreeId, updates) =>
      set((s) => {
        const existing = s.fileSearchStateByWorktree[worktreeId]
        const base = existing || defaultFileSearchState()
        const next = { ...base, ...updates }
        // Switching workspaces cancels the outgoing idle search; a no-op write would re-notify every subscriber.
        // Why: a cancel after a workspace is purged must not recreate its entry.
        if (shallow(base, next)) {
          return s
        }
        const updated = {
          ...s.fileSearchStateByWorktree,
          [worktreeId]: next
        }
        return {
          fileSearchStateByWorktree:
            updates.results !== undefined && updates.results !== null
              ? trimBackgroundFileSearchResults(updated, worktreeId, s.activeWorktreeId)
              : updated
        }
      }),
    consumeFileSearchSeedRequest: (worktreeId, seedRequestId) =>
      set((s) => {
        const current = s.fileSearchStateByWorktree[worktreeId]
        if (!current || current.seedRequestId !== seedRequestId) {
          return s
        }
        const next = { ...current }
        delete next.seedRequestId
        delete next.seedKind
        return {
          fileSearchStateByWorktree: {
            ...s.fileSearchStateByWorktree,
            [worktreeId]: next
          }
        }
      }),
    consumeFileSearchFocusRequest: (worktreeId, focusRequestId) =>
      set((s) => {
        const current = s.fileSearchStateByWorktree[worktreeId]
        if (!current || current.focusRequestId !== focusRequestId) {
          return s
        }
        const next = { ...current }
        delete next.focusRequestId
        return {
          fileSearchStateByWorktree: {
            ...s.fileSearchStateByWorktree,
            [worktreeId]: next
          }
        }
      }),
    toggleFileSearchCollapsedFile: (worktreeId, filePath) =>
      set((s) => {
        const current = s.fileSearchStateByWorktree[worktreeId]
        if (!current) {
          return s
        }
        const nextCollapsed = new Set(current.collapsedFiles)
        if (nextCollapsed.has(filePath)) {
          nextCollapsed.delete(filePath)
        } else {
          nextCollapsed.add(filePath)
        }
        return {
          fileSearchStateByWorktree: {
            ...s.fileSearchStateByWorktree,
            [worktreeId]: { ...current, collapsedFiles: nextCollapsed }
          }
        }
      }),
    clearFileSearch: (worktreeId) =>
      set((s) => {
        const current = s.fileSearchStateByWorktree[worktreeId]
        // Why: clearing an already empty search must not clone the per-worktree map on every key.
        if (
          !current ||
          (!current.query &&
            !current.results &&
            !current.resultOwner &&
            !current.loading &&
            !current.error &&
            current.collapsedFiles.size === 0)
        ) {
          return s
        }
        return {
          fileSearchStateByWorktree: {
            ...s.fileSearchStateByWorktree,
            [worktreeId]: {
              ...current,
              query: '',
              results: null,
              resultOwner: null,
              loading: false,
              error: null,
              collapsedFiles: new Set()
            }
          }
        }
      })
  }
}

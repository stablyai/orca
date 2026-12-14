import { useAppStore } from '@/store/index'
import type { FileSearchWorktreeState } from '@/store/slices/editor/types/file-search-worktree-state'

/** What a scan ran with; a publish is dropped once the store no longer describes the same search. */
type SearchSnapshot = {
  query: string
  caseSensitive: boolean
  wholeWord: boolean
  useRegex: boolean
  includePattern: string
  excludePattern: string
  searchRevision: number | undefined
}

export function takeFileSearchRequestSnapshot(
  query: string,
  state: FileSearchWorktreeState | undefined,
  searchRevision: number | undefined
): SearchSnapshot {
  return {
    query,
    caseSensitive: state?.caseSensitive ?? false,
    wholeWord: state?.wholeWord ?? false,
    useRegex: state?.useRegex ?? false,
    includePattern: state?.includePattern ?? '',
    excludePattern: state?.excludePattern ?? '',
    searchRevision
  }
}

export function isFileSearchRequestSnapshotCurrent(
  snapshot: SearchSnapshot,
  worktreeId: string
): boolean {
  const state = useAppStore.getState().fileSearchStateByWorktree[worktreeId]
  const current = takeFileSearchRequestSnapshot(state?.query ?? '', state, state?.searchRevision)
  return (
    current.query === snapshot.query &&
    current.caseSensitive === snapshot.caseSensitive &&
    current.wholeWord === snapshot.wholeWord &&
    current.useRegex === snapshot.useRegex &&
    current.includePattern === snapshot.includePattern &&
    current.excludePattern === snapshot.excludePattern &&
    current.searchRevision === snapshot.searchRevision
  )
}

import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import {
  isGitStatusEntry,
  type CombinedDiffFileTreeEntry
} from '../resolve-changes/combined-diff-section-identity'
import type { CombinedDiffEntrySet } from '../resolve-changes/use-combined-diff-entry-set'
import type { CombinedDiffSectionLoadRegistry } from './combined-diff-section-load-registry'

// Missing status means it has not loaded yet, which cannot prove the source left its area.
export function hasLostSnapshotSource(
  liveStatus: readonly GitStatusEntry[] | undefined,
  entry: Pick<GitStatusEntry, 'area' | 'path'>
): boolean {
  return (
    liveStatus !== undefined &&
    !liveStatus.some((row) => row.area === entry.area && row.path === entry.path)
  )
}

// A commit or discard can remove the source before a deferred or in-flight reload applies;
// HEAD-vs-index would then replace the reviewed snapshot body with an empty diff.
export function lostSnapshotSourceGuard(
  { worktreeId }: Pick<OpenFile, 'worktreeId'>,
  { hasUncommittedEntriesSnapshot }: Pick<CombinedDiffEntrySet, 'hasUncommittedEntriesSnapshot'>,
  entry: CombinedDiffFileTreeEntry,
  section: DiffSection | undefined,
  {
    loadedIndicesRef,
    supersededLoadIndicesRef
  }: Pick<CombinedDiffSectionLoadRegistry, 'loadedIndicesRef' | 'supersededLoadIndicesRef'>,
  index: number
): () => boolean {
  if (
    !hasUncommittedEntriesSnapshot ||
    !isGitStatusEntry(entry) ||
    !section?.diffResult ||
    section.error
  ) {
    return () => false
  }
  return () => {
    if (!hasLostSnapshotSource(useAppStore.getState().gitStatusByWorktree[worktreeId], entry)) {
      return false
    }
    loadedIndicesRef.current.add(index)
    supersededLoadIndicesRef.current.delete(index)
    return true
  }
}

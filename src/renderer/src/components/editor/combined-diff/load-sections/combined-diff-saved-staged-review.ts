import { useAppStore } from '@/store'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type { DiffSection } from '../../diff/sections/diff-section-types'
import type { CombinedDiffFileTreeEntry } from '../resolve-changes/combined-diff-section-identity'
import type { CombinedDiffSectionLoadRegistry } from './combined-diff-section-load-registry'

export function stagedReviewGuard(
  file: OpenFile,
  entry: CombinedDiffFileTreeEntry,
  section: DiffSection | undefined,
  { loadedIndicesRef, supersededLoadIndicesRef }: CombinedDiffSectionLoadRegistry,
  index: number
): () => boolean {
  if (
    file.uncommittedEntriesSnapshot === undefined ||
    !('area' in entry) ||
    entry.area !== 'staged' ||
    !section?.diffResult ||
    section.error
  ) {
    return () => false
  }
  return () => {
    const liveStatus = useAppStore.getState().gitStatusByWorktree[file.worktreeId]
    if (!liveStatus || liveStatus.some((row) => row.area === 'staged' && row.path === entry.path)) {
      return false
    }
    loadedIndicesRef.current.add(index)
    supersededLoadIndicesRef.current.delete(index)
    return true
  }
}

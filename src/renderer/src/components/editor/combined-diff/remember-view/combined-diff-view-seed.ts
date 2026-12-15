import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { hasUnsavedEdit } from '../load-sections/combined-diff-section-load-state'
import { getRetainedResolvedSnapshotEntries } from '../resolve-changes/combined-diff-git-status-signature'
import {
  readCombinedDiffViewMemory,
  type CombinedDiffViewSuccession
} from './combined-diff-view-cache'

/** What a mounting viewer takes from its remembered view; holds no file bodies. */
export type CombinedDiffViewSeed = {
  scrollTop: number
  scrollAnchor: VirtualizedScrollAnchor
  /** Rows with unsaved edits, listed before the remembered sections are back in the viewer. */
  unsavedEntries: GitStatusEntry[]
}

/** Previews inheritance before render; the restore hook's claim moves it only after virtualizer seeding. */
export function readCombinedDiffViewSeed(
  viewStateKey: string,
  worktreeId: string,
  succession?: CombinedDiffViewSuccession
): CombinedDiffViewSeed {
  const memory = readCombinedDiffViewMemory(
    viewStateKey,
    succession ? { worktreeId, succession } : undefined
  )
  return {
    scrollTop: memory?.scrollTop ?? 0,
    scrollAnchor: memory?.scrollAnchor ?? null,
    unsavedEntries: getRetainedResolvedSnapshotEntries(
      memory?.view?.sections.filter(hasUnsavedEdit) ?? []
    )
  }
}

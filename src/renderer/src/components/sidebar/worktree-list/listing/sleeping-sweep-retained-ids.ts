import { hasWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'

const NO_RETAINED_IDS: ReadonlySet<string> = new Set()
// Why: store-side readers (removal successor) must see the same grace rows the sidebar shows.
let committedRetainedIds = NO_RETAINED_IDS

export function getSidebarSleepingSweepRetainedIds(): ReadonlySet<string> {
  return committedRetainedIds
}

export const isRestoringWorktreeAwake = (worktreeId: string): boolean =>
  !hasWorktreeSleepIntent(worktreeId)

export function commitSidebarSleepingSweepRetainedIds(
  ids: ReadonlySet<string> | undefined
): () => void {
  committedRetainedIds = ids ?? NO_RETAINED_IDS
  return () => {
    committedRetainedIds = NO_RETAINED_IDS
  }
}

import { withAcknowledgedBrowserPageInventory } from './browser-page-inventory'
import { graphState } from './graph-state'
import type {
  RuntimeMobileSessionTabsPublication,
  RuntimeMobileSessionTabsSnapshot
} from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

export function partitionMobileSessionPublication(snapshots: RuntimeMobileSessionTabsSnapshot[]): {
  changed: RuntimeMobileSessionTabsPublication[]
  unchangedWorktrees: string[]
} {
  const changed: RuntimeMobileSessionTabsPublication[] = []
  const unchangedWorktrees: string[] = []
  for (const snapshot of snapshots) {
    const published = graphState.publishedMobileSessionSnapshotByWorktree.get(snapshot.worktree)
    if (published === snapshot) {
      unchangedWorktrees.push(snapshot.worktree)
    } else {
      changed.push(withAcknowledgedBrowserPageInventory(snapshot, published))
    }
  }
  return { changed, unchangedWorktrees }
}

export function commitMobileSessionPublication(
  snapshots: RuntimeMobileSessionTabsSnapshot[],
  resyncWorktrees: string[] | undefined
): void {
  const published = new Set<string>()
  for (const snapshot of snapshots) {
    published.add(snapshot.worktree)
    graphState.publishedMobileSessionSnapshotByWorktree.set(snapshot.worktree, snapshot)
  }
  for (const worktreeId of graphState.publishedMobileSessionSnapshotByWorktree.keys()) {
    if (!published.has(worktreeId)) {
      graphState.publishedMobileSessionSnapshotByWorktree.delete(worktreeId)
    }
  }
  for (const worktreeId of resyncWorktrees ?? []) {
    graphState.publishedMobileSessionSnapshotByWorktree.delete(worktreeId)
  }
}

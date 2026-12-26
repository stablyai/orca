import {
  UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH,
  type RuntimeMobileSessionTabsResult,
  type RuntimeMobileSessionTabsSnapshot
} from '#shared/remote-runtime/session-graph/runtime-session-contracts'

// Only unpublished graphs mean ask later; published graphs without an entry are empty, allowing the first terminal create.
export function emptySessionTabsFrame(
  worktreeId: string,
  publishedEpoch: number | null
): RuntimeMobileSessionTabsResult {
  return {
    worktree: worktreeId,
    publicationEpoch:
      publishedEpoch === null ? UNPUBLISHED_WORKTREE_PUBLICATION_EPOCH : `empty:${publishedEpoch}`,
    snapshotVersion: 0,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabs: []
  }
}

export function emptyMobileSessionTabsSnapshot(
  worktree: string,
  worktreeInstanceId: string | undefined,
  publicationEpoch: string
): RuntimeMobileSessionTabsSnapshot {
  return {
    worktree,
    ...(worktreeInstanceId ? { worktreeInstanceId } : {}),
    publicationEpoch,
    snapshotVersion: 0,
    activeGroupId: null,
    activeTabId: null,
    activeTabType: null,
    tabs: []
  }
}

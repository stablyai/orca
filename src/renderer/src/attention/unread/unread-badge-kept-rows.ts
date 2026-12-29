import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { Worktree } from '#shared/worktree/types'
import {
  countUnreadRowsKeptByLineage,
  indexUnreadBadgeLineage,
  NO_HIDDEN_UNREAD,
  type UnreadBadgeLineage
} from './unread-badge-count'
import {
  isLineageMetadataInvalidated,
  sameBucketLineageVisibility,
  sameHiddenUnread
} from './unread-badge-lineage-invalidation'
import { sidebarParentIdentityReader } from './unread-badge-parent-identities'
import type { RepoUnreadChange, WorktreeCountScope } from './unread-badge-repo-counts'

function isLineageStale(
  previous: AppState | undefined,
  state: AppState,
  repoChanges: readonly RepoUnreadChange[] | 'all'
): boolean {
  return (
    !previous ||
    repoChanges === 'all' ||
    isLineageMetadataInvalidated(
      previous,
      state,
      selectFolderWorkspaces(previous),
      selectFolderWorkspaces(state)
    ) ||
    repoChanges.some(
      ({ before, after }) => !sameBucketLineageVisibility(before?.bucket, after?.bucket ?? [])
    )
  )
}

/** Counts unread rows hidden on their own that the sidebar still lists for their lineage. */
export function createKeptUnreadRowCounter() {
  // Why cached: unread flips on hidden parents do not change lineage structure or row visibility.
  let lineage: UnreadBadgeLineage | null = null
  const shownByIdentity = new Map<string, boolean>()
  const keptByRepo = new Map<string, number>()
  let total = 0

  const forgetKept = (): void => {
    keptByRepo.clear()
    total = 0
  }

  return ({
    previous,
    state,
    repoChanges,
    hiddenUnreadByRepo,
    scopeOf
  }: {
    previous: AppState | undefined
    state: AppState
    repoChanges: readonly RepoUnreadChange[] | 'all'
    hiddenUnreadByRepo: ReadonlyMap<string, readonly Worktree[]>
    scopeOf: () => WorktreeCountScope
  }): number => {
    if (lineage && isLineageStale(previous, state, repoChanges)) {
      lineage = null
      shownByIdentity.clear()
      forgetKept()
    }
    if (hiddenUnreadByRepo.size === 0) {
      forgetKept()
      return 0
    }
    let staleRepoIds: Iterable<string>
    if (!lineage || repoChanges === 'all') {
      lineage = indexUnreadBadgeLineage(
        selectSidebarChildrenByParentIdentity(state, state.runtimeStatusByEnvironmentId),
        sidebarParentIdentityReader(state),
        getIndexedAllWorktrees(selectWorktreesByRepo(state)),
        scopeOf()
      )
      staleRepoIds = hiddenUnreadByRepo.keys()
    } else {
      staleRepoIds = repoChanges
        .filter(
          ({ before, after }) =>
            !sameHiddenUnread(
              before?.hiddenUnread ?? NO_HIDDEN_UNREAD,
              after?.hiddenUnread ?? NO_HIDDEN_UNREAD
            )
        )
        .map(({ repoId }) => repoId)
    }
    for (const repoId of staleRepoIds) {
      const rows = hiddenUnreadByRepo.get(repoId) ?? NO_HIDDEN_UNREAD
      const kept = countUnreadRowsKeptByLineage(rows, lineage, scopeOf(), shownByIdentity)
      total += kept - (keptByRepo.get(repoId) ?? 0)
      keptByRepo.set(repoId, kept)
    }
    return total
  }
}

import { beginEnclosingWorktreeRemoval } from '@/store/workspaces/selection/active-worktree-deselection-intent'
import type { WorktreeSlice } from '../../worktree-slice-contract'
import { toRuntimeExecutionHostId } from '#shared/execution-host/execution-host'
import { pruneRemovedRuntimeHostMetadata } from '../removed-runtime-host-metadata'
import { pruneRemovedRuntimeHostCaches } from '../removed-runtime-host-caches'
import { changedCatalogs, separateRemovedRuntimeHosts } from './removed-runtime-host-ownership'
import { retireRemovedHostStamps } from './worktree-purge-state'
import { purgeRemovedRuntimeTargets } from './removed-runtime-host-surface-purge'
import { removeWorktreeVisitEntriesForTargets } from '@/lib/workspace/activation/worktree-visit-recency'
import { settleAttentionRemovedBy } from '@/store/slices/workspace-attention/attention-removal-follow-up'
import { flushRetiredHostEdits } from '../removed-workspace-unsaved-files'
import { forgetRemovedDefaultBrowserProfileHosts } from '@/store/slices/browser/hosts/browser-host-state'
import type { AppStoreGet, AppStoreSet } from '@/store/types'

export function createPurgeStaleRuntimeHostState(
  set: AppStoreSet,
  get: AppStoreGet
): WorktreeSlice['purgeStaleRuntimeHostState'] {
  const purge = (removed: ReadonlySet<string>): void => {
    if (removed.size === 0) {
      return
    }
    // Why before the purge: delayed views must commit text it may offer back.
    flushRetiredHostEdits(get(), removed)
    forgetRemovedDefaultBrowserProfileHosts(removed)
    // Why no flag settle: the purged host's rows are dropped here, and a surviving same-id row on
    // another host must keep its own flag (a marker-less Mark as unread included).
    settleAttentionRemovedBy(
      set,
      get,
      () =>
        get().updateAgentStatusState((s, changedPaneKeys) => {
          const { targets, remaining } = separateRemovedRuntimeHosts(s, removed)
          const targetPurge = purgeRemovedRuntimeTargets(s, targets, removed, changedPaneKeys)
          let purgeState = targetPurge.patch
          const currentLastVisited =
            purgeState.lastVisitedAtByWorktreeId ?? s.lastVisitedAtByWorktreeId
          const nextLastVisitedAtByWorktreeId = removeWorktreeVisitEntriesForTargets(
            currentLastVisited,
            targets
          )
          if (nextLastVisitedAtByWorktreeId !== currentLastVisited) {
            purgeState = { ...purgeState, lastVisitedAtByWorktreeId: nextLastVisitedAtByWorktreeId }
          }

          const catalogPatch = changedCatalogs(s, remaining)
          const hostMetadataPatch = pruneRemovedRuntimeHostMetadata(
            { ...s, ...purgeState },
            removed
          )
          const hostCachePatch = pruneRemovedRuntimeHostCaches(s, removed)
          if (
            !hostCachePatch &&
            Object.keys(catalogPatch).length === 0 &&
            !hostMetadataPatch &&
            !targetPurge.changed
          ) {
            return s
          }

          const survivingRepoIds = new Set(remaining.repos.map((repo) => repo.id))
          return {
            ...purgeState,
            ...retireRemovedHostStamps(
              { ...s, ...purgeState },
              targets,
              remaining.folderWorkspaces
            ),
            ...hostMetadataPatch,
            ...hostCachePatch,
            ...catalogPatch,
            ...(catalogPatch.worktreesByRepo || catalogPatch.detectedWorktreesByRepo
              ? { sortEpoch: s.sortEpoch + 1 }
              : {}),
            // Why: mirror validateRepoScopedUi so a filtered/active sidebar can't reference a purged repo id.
            ...(catalogPatch.repos
              ? {
                  activeRepoId:
                    s.activeRepoId && survivingRepoIds.has(s.activeRepoId) ? s.activeRepoId : null,
                  filterRepoIds: s.filterRepoIds.filter((repoId) => survivingRepoIds.has(repoId))
                }
              : {})
          }
        }),
      { settleFlags: false }
    )
  }
  return (ids) => {
    const removed = new Set(ids)
    const finishRemovals = [...removed].map((id) =>
      beginEnclosingWorktreeRemoval({ hostId: toRuntimeExecutionHostId(id) })
    )
    try {
      purge(removed)
    } finally {
      finishRemovals.forEach((finish) => finish())
    }
  }
}

import { useEffect, useMemo, useRef, useState } from 'react'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  persistWorktreeSortOrderByHost,
  type PersistedSortOrderByHost
} from '@/lib/workspace/persistence/worktree-sort-order-persistence'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  rankSidebarFeedDoneLane,
  rankSidebarFeedWorktrees,
  type SidebarFeedIndex
} from '../../../../../../shared/sidebar-list/feed/sidebar-feed-index'
import { rankWorktreesForSort } from '../../../../../../shared/sidebar-list/sorting/smart-sort'
import {
  rankDoneLane,
  type StatusLaneView
} from '../../../../../../shared/sidebar-list/sorting/done-lane-recency'
import type { Worktree } from '../../../../../../shared/worktree/types'
import {
  ranksFollowPersistedOrder,
  smartSortPhase
} from '../../../../../../shared/sidebar-list/sorting/smart-sort-phase'
import { createIncrementalStampSortTracker } from './incremental-stamp-sort'
import { useReusedArrayIdentity } from './use-reused-array-identity'
import { useSidebarListSession } from '@/components/sidebar/sidebar-feed/sidebar-list-session'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import {
  getWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { withWorkspaceActivityStamps } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-client'
import {
  createSortOrderPersistCoalescer,
  type SortOrderPersistCoalescer
} from './sort-order-persist-coalescer'

const EMPTY_REPO_MAP = new Map<string, Repo>()

type SortOrderArgs = StatusLaneView & { repoMap: Map<string, Repo> }

type SidebarSortOrder = {
  sortedIds: string[]
  /** The Done lane's own order from the same sort; `sortedIds` alone is saved. */
  doneLaneOrder: string[]
}

export function useSidebarFeedSortOrder(
  index: SidebarFeedIndex,
  { groupBy, sortBy, workspaceStatuses }: StatusLaneView
): SidebarSortOrder {
  const ranked = useMemo(() => rankSidebarFeedWorktrees(index, sortBy), [index, sortBy])
  const doneLaneOrder = useMemo(
    () => rankSidebarFeedDoneLane(index, { groupBy, sortBy, workspaceStatuses }),
    [index, groupBy, sortBy, workspaceStatuses]
  )
  return { sortedIds: useReusedArrayIdentity(ranked), doneLaneOrder }
}

function useDoneLaneOrder(
  sorted: readonly Worktree[],
  { groupBy, sortBy, workspaceStatuses }: StatusLaneView,
  now: number
): string[] {
  return useMemo(
    () => rankDoneLane(sorted, { groupBy, sortBy, workspaceStatuses }, now),
    [sorted, groupBy, sortBy, workspaceStatuses, now]
  )
}

// Compute settled order synchronously; selection side effects must not reorder rows under the user.
function useSettledSidebarWorktreeSortOrder(args: SortOrderArgs): SidebarSortOrder {
  const { repoMap, sortBy } = args
  // repoMap is only consulted by the 'repo' comparator; gate it so unrelated repo updates do not re-sort.
  const sortRepoMap = sortBy === 'repo' ? repoMap : EMPTY_REPO_MAP
  // Coalesce sort bumps so bursts cannot make rows jump.
  const settledSortEpoch = useAppStoreKey('settledSortEpoch')
  const sortOrderEpoch = useAppStoreKey('sortOrderEpoch')

  // Why a latching ref: a live signal makes Smart authoritative for the session, even after that activity ends.
  const sessionHasHadLiveSmartSignal = useRef(false)
  const lastPersistedSortOrderByHost = useRef<PersistedSortOrderByHost | null>(null)
  const coalescerRef = useRef<SortOrderPersistCoalescer | null>(null)
  coalescerRef.current ??= createSortOrderPersistCoalescer((ids) => {
    if (isSecondaryAppWindow()) {
      return
    }
    persistWorktreeSortOrderByHost(
      useAppStore.getState(),
      ids.map(getWorktreeIdFromHostIdentity),
      (lastPersistedSortOrderByHost.current ??= new Map())
    )
  })
  // Why: cold Smart and Manual fallback rows rank by sortOrder and never persist it, so they can follow another client's save without looping.
  const followsPersistedRanks = ranksFollowPersistedOrder(
    sortBy,
    sessionHasHadLiveSmartSignal.current
  )
  const persistedRankTrigger = followsPersistedRanks ? sortOrderEpoch : 0

  const recomputedSort = useMemo(() => {
    const state = useAppStore.getState()
    // oxlint-disable-next-line react/purity -- smart-sort intentionally snapshots wall time on each recompute.
    const now = Date.now()
    const ranking = rankWorktreesForSort({
      worktrees: withWorkspaceActivityStamps(
        getIndexedAllWorktrees(selectWorktreesByRepo(state)).filter(
          (worktree) => !worktree.isArchived
        ),
        state
      ),
      sortBy,
      latched: sessionHasHadLiveSmartSignal.current,
      repoMap: sortRepoMap,
      now,
      sources: {
        tabsByWorktree: state.tabsByWorktree,
        agentStatusByPaneKey: state.agentStatusByPaneKey,
        runtimePaneTitlesByTabId: state.runtimePaneTitlesByTabId,
        ptyIdsByTabId: state.ptyIdsByTabId,
        migrationUnsupportedByPtyId: state.migrationUnsupportedByPtyId,
        terminalLayoutsByTabId: state.terminalLayoutsByTabId,
        attentionForWorktree: (worktree, now) =>
          state.agentStatusByPaneKey.projection.attention(
            worktree.id,
            worktree.lastActivityAt,
            now
          ),
        hasFreshAttributedStatus: () => state.agentStatusByPaneKey.projection.hasFreshEvidence()
      }
    })
    return {
      // Why host identity: same-id copies on two machines are separate cards with their own ranks.
      sortedIds: ranking.sorted.map(getWorktreeHostIdentity),
      sorted: ranking.sorted,
      now,
      detectedLiveSmartSignal: ranking.detectedLiveSmartSignal
    }
    // settledSortEpoch is an intentional trigger not read in the memo; its change signals a recompute.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [settledSortEpoch, persistedRankTrigger, sortRepoMap, sortBy])
  // Why: stable ID order prevents rank-only refreshes from echoing an unchanged snapshot.
  const sortedIds = useReusedArrayIdentity(recomputedSort.sortedIds)

  // Why: main's sleeping retention lives as long as this list.
  useSidebarListSession()

  // Why after commit: a discarded render must not latch Smart onto a live signal that never committed.
  useEffect(() => {
    if (recomputedSort.detectedLiveSmartSignal) {
      sessionHasHadLiveSmartSignal.current = true
    }
  }, [recomputedSort.detectedLiveSmartSignal])

  // Why: only persist during live sessions so cold start reads the persisted order instead of overwriting it.
  // Secondary pop-out windows skip automatic smart-sort writes so they cannot fight or duplicate the primary window.
  useEffect(() => {
    const coalescer = coalescerRef.current!
    if (isSecondaryAppWindow()) {
      coalescer.cancel()
      lastPersistedSortOrderByHost.current = null
      return
    }
    if (smartSortPhase(sortBy, sessionHasHadLiveSmartSignal.current) !== 'live') {
      // Flush any trailing live smart order before leaving live (e.g. Smart -> Manual) so the on-screen order is not lost.
      coalescer.flush()
      // Why: clear the dedupe cache outside live Smart so returning after Manual or external saves still writes.
      lastPersistedSortOrderByHost.current = null
      return
    }
    if (sortedIds.length === 0) {
      coalescer.cancel()
      lastPersistedSortOrderByHost.current = null
      return
    }
    coalescer.schedule(sortedIds)
  }, [sortedIds, sortBy])

  // Unmount flushes pending writes; close dispatches beforeunload while mounted so IPC precedes main's quit flush.
  useEffect(() => {
    const flush = (): void => {
      coalescerRef.current?.flush()
    }
    window.addEventListener('beforeunload', flush)
    return () => {
      window.removeEventListener('beforeunload', flush)
      flush()
    }
  }, [])

  return {
    sortedIds,
    doneLaneOrder: useDoneLaneOrder(recomputedSort.sorted, args, recomputedSort.now)
  }
}

/** Rank by host-owned stamps without clocks, settle windows or latches; same-ID host copies retain separate ranks. */
function useStampSidebarWorktreeSortOrder(args: SortOrderArgs): SidebarSortOrder {
  const { repoMap, sortBy } = args
  const sortRepoMap = sortBy === 'repo' ? repoMap : EMPTY_REPO_MAP
  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const [sortTracker] = useState(createIncrementalStampSortTracker)
  const sortState = useMemo(
    () => sortTracker.advance(worktreesByRepo, sortBy, sortRepoMap),
    [sortTracker, worktreesByRepo, sortRepoMap, sortBy]
  )
  // Why effect: React can replay or discard render, so commit incremental state only after commit.
  useEffect(() => {
    sortTracker.commit(sortState)
  }, [sortTracker, sortState])
  const sortedIds = useReusedArrayIdentity(sortState.sortedIds)
  // Why: main's sleeping retention lives as long as this list.
  useSidebarListSession()
  // Host stamps read no clock.
  return { sortedIds, doneLaneOrder: useDoneLaneOrder(sortState.sortedWorktrees, args, 0) }
}

export const useSidebarWorktreeSortOrder = ORCA_SIDEBAR_INPUTS_IS_MAIN
  ? useStampSidebarWorktreeSortOrder
  : useSettledSidebarWorktreeSortOrder

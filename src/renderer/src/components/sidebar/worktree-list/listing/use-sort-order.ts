import { useEffect, useMemo, useRef } from 'react'
import { useAppStore } from '@/store/index'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  persistWorktreeSortOrderByHost,
  type PersistedSortOrderByHost
} from '@/lib/workspace/persistence/worktree-sort-order-persistence'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import {
  NO_LIVE_SMART_SORT_SOURCES,
  rankWorktreesForSort
} from '../../../../../../shared/sidebar-list/sorting/smart-sort'
import type { WorkspaceSortBy as SortBy } from '../../../../../../shared/workspace-view/workspace-row-sort'
import {
  ranksFollowPersistedOrder,
  smartSortPhase
} from '../../../../../../shared/sidebar-list/sorting/smart-sort-phase'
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

const EMPTY_REPO_MAP = new Map<string, Repo>()
const SORT_ORDER_PERSIST_DEBOUNCE_MS = 500

// Compute settled order synchronously; selection side effects must not reorder rows under the user.
function useSettledSidebarWorktreeSortOrder(args: {
  repoMap: Map<string, Repo>
  sortBy: SortBy
}): string[] {
  const { repoMap, sortBy } = args
  // repoMap is only consulted by the 'repo' comparator; gate it so unrelated repo updates do not re-sort.
  const sortRepoMap = sortBy === 'repo' ? repoMap : EMPTY_REPO_MAP
  // Coalesce sort bumps so bursts cannot make rows jump.
  const settledSortEpoch = useAppStore((s) => s.settledSortEpoch)
  const sortOrderEpoch = useAppStore((s) => s.sortOrderEpoch)

  // Why a latching ref: a live signal makes Smart authoritative for the session, even after that activity ends.
  const sessionHasHadLiveSmartSignal = useRef(false)
  const lastPersistedSortOrderByHost = useRef<PersistedSortOrderByHost | null>(null)
  const pendingPersistIdsRef = useRef<readonly string[] | null>(null)
  const persistTimerRef = useRef<number | null>(null)
  // Why: cold Smart and Manual fallback rows rank by sortOrder and never persist it, so they can follow another client's save without looping.
  const followsPersistedRanks = ranksFollowPersistedOrder(
    sortBy,
    sessionHasHadLiveSmartSignal.current
  )
  const persistedRankTrigger = followsPersistedRanks ? sortOrderEpoch : 0

  const recomputedSort = useMemo(() => {
    const state = useAppStore.getState()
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
      now: Date.now(),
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
    const clearPending = (): void => {
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current)
        persistTimerRef.current = null
      }
      pendingPersistIdsRef.current = null
    }
    if (
      isSecondaryAppWindow() ||
      smartSortPhase(sortBy, sessionHasHadLiveSmartSignal.current) !== 'live'
    ) {
      clearPending()
      // Why: clear the dedupe cache outside live Smart so returning after Manual or external saves still writes.
      lastPersistedSortOrderByHost.current = null
      return
    }
    if (sortedIds.length === 0) {
      clearPending()
      lastPersistedSortOrderByHost.current = null
      return
    }
    pendingPersistIdsRef.current = sortedIds
    if (persistTimerRef.current !== null) {
      window.clearTimeout(persistTimerRef.current)
    }
    // Coalesce bursty repo-load sort updates into one IPC + persistence write per settled burst.
    persistTimerRef.current = window.setTimeout(() => {
      persistTimerRef.current = null
      const latestIds = pendingPersistIdsRef.current
      pendingPersistIdsRef.current = null
      if (!latestIds || latestIds.length === 0) {
        return
      }
      persistWorktreeSortOrderByHost(
        useAppStore.getState(),
        latestIds.map(getWorktreeIdFromHostIdentity),
        (lastPersistedSortOrderByHost.current ??= new Map())
      )
    }, SORT_ORDER_PERSIST_DEBOUNCE_MS)
  }, [sortedIds, sortBy])

  useEffect(() => {
    return () => {
      if (persistTimerRef.current !== null) {
        window.clearTimeout(persistTimerRef.current)
        persistTimerRef.current = null
      }
      const pending = pendingPersistIdsRef.current
      pendingPersistIdsRef.current = null
      if (pending && pending.length > 0 && !isSecondaryAppWindow()) {
        persistWorktreeSortOrderByHost(
          useAppStore.getState(),
          pending.map(getWorktreeIdFromHostIdentity),
          (lastPersistedSortOrderByHost.current ??= new Map())
        )
      }
    }
  }, [])

  return sortedIds
}

/** Rank by host-owned stamps without clocks, settle windows or latches; same-ID host copies retain separate ranks. */
function useStampSidebarWorktreeSortOrder(args: {
  repoMap: Map<string, Repo>
  sortBy: SortBy
}): string[] {
  const { repoMap, sortBy } = args
  const sortRepoMap = sortBy === 'repo' ? repoMap : EMPTY_REPO_MAP
  const worktreesByRepo = useAppStore((s) => selectWorktreesByRepo(s))
  const ranked = useMemo(
    () =>
      rankWorktreesForSort({
        worktrees: getIndexedAllWorktrees(worktreesByRepo).filter(
          (worktree) => !worktree.isArchived
        ),
        sortBy,
        latched: false,
        repoMap: sortRepoMap,
        // Stamps read no clock and no live sources.
        now: 0,
        sources: NO_LIVE_SMART_SORT_SOURCES
      }).sorted.map(getWorktreeHostIdentity),
    [worktreesByRepo, sortRepoMap, sortBy]
  )
  const sortedIds = useReusedArrayIdentity(ranked)
  // Why: main's sleeping retention lives as long as this list.
  useSidebarListSession()
  return sortedIds
}

export const useSidebarWorktreeSortOrder = ORCA_SIDEBAR_INPUTS_IS_MAIN
  ? useStampSidebarWorktreeSortOrder
  : useSettledSidebarWorktreeSortOrder

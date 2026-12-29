import { useEffect, useMemo, useRef } from 'react'
import type { BotWorkerSortBy } from '#shared/bots/sidebar/bot-sidebar-view'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { getIndexedRepoMap } from '@/store/repos/repository-catalog-index'
import { useOrderHeldWhileEngaged } from '@/components/sidebar/worktree-list/listing/use-order-hold'
import type { Worktree } from '../../../../../shared/worktree/types'
import { rankWorktreesForSort } from '../../../../../shared/sidebar-list/sorting/smart-sort'
import { ranksFollowPersistedOrder } from '../../../../../shared/sidebar-list/sorting/smart-sort-phase'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { withWorkspaceActivityStamps } from '@/store/slices/worktrees/session/workspace-activity-stamps'
import { botSmartSortSources } from '../sidebar/ordering/bot-smart-sort-sources'

/** Reuse the project list's ranking and its pointer hold for Smart order. */
export function useBotWorkspaceOrder(
  worktrees: readonly Worktree[],
  sortBy: BotWorkerSortBy
): Worktree[] {
  // Re-rank when the project list does, so a bot's lines never move more often than its rows.
  const settledSortEpoch = useAppStoreKey('settledSortEpoch')
  const sortOrderEpoch = useAppStoreKey('sortOrderEpoch')
  // Latched like the project list: once live, Smart stays live after the activity ends.
  const latchedRef = useRef(false)
  const persistedRankTrigger = ranksFollowPersistedOrder(sortBy, latchedRef.current)
    ? sortOrderEpoch
    : 0
  const ranking = useMemo(() => {
    const state = useAppStore.getState()
    const ranked = rankWorktreesForSort({
      worktrees: [...withWorkspaceActivityStamps(worktrees, state)],
      sortBy,
      latched: latchedRef.current,
      repoMap: getIndexedRepoMap(state.repos),
      // oxlint-disable-next-line react/purity -- smart-sort intentionally snapshots wall time on each recompute.
      now: Date.now(),
      sources: botSmartSortSources(state)
    })
    return {
      ids: ranked.sorted.map(getWorktreeHostIdentity),
      detectedLiveSmartSignal: ranked.detectedLiveSmartSignal
    }
    // The epochs are recompute triggers, not reads.
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [worktrees, sortBy, settledSortEpoch, persistedRankTrigger])
  // After commit, so a discarded render cannot latch on a signal that never showed.
  useEffect(() => {
    if (ranking.detectedLiveSmartSignal) {
      latchedRef.current = true
    }
  }, [ranking.detectedLiveSmartSignal])
  const shownIds = useOrderHeldWhileEngaged(ranking.ids, sortBy, 'bots')
  return useMemo(() => {
    const byId = new Map<string, Worktree>(
      worktrees.map((worktree) => [getWorktreeHostIdentity(worktree), worktree])
    )
    return shownIds.flatMap((id) => byId.get(id) ?? [])
  }, [shownIds, worktrees])
}

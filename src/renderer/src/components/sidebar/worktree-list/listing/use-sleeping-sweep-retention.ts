import { useEffect, useMemo, useRef, useState } from 'react'
import { hasActiveWorkspaceActivity } from '@/lib/workspace/activity/worktree-activity-state'
import { recomputeOn } from '@/lib/recompute-on'
import { hasWorktreeSleepIntent } from '@/lib/workspace/sleep/worktree-sleep-intent'
import { getIndexedAllWorktrees } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  cloneSleepingSweepRetentionState,
  createSleepingSweepRetentionState,
  updateSleepingSweepRetention
} from '../../../../../../shared/sidebar-list/selection/sleeping-sweep-retention'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { VisibleWorktreeOptions } from './compute-visible-worktrees'

type SweepActivityInputs = Pick<
  VisibleWorktreeOptions,
  | 'tabsByWorktree'
  | 'ptyIdsByTabId'
  | 'worktreeIdsWithLivePty'
  | 'browserTabsByWorktree'
  | 'worktreeIdsWithLiveAgent'
  | 'worktreeIdsWithStructuredChat'
>

const NO_RETAINED_IDS: ReadonlySet<string> = new Set()
const DISABLED_RETENTION_PASS = {
  retainedIds: undefined,
  nextExpiryInMs: null,
  state: null,
  restoringIds: []
} as const
// Why: store-side readers (removal successor) must see the same grace rows the sidebar shows.
let committedRetainedIds = NO_RETAINED_IDS

export function getSidebarSleepingSweepRetainedIds(): ReadonlySet<string> {
  return committedRetainedIds
}

export const isRestoringWorktreeAwake = (worktreeId: string): boolean =>
  !hasWorktreeSleepIntent(worktreeId)

/** Rows the "Hide sleeping" sweep must keep through a transient PTY rebind gap (#15996). */
export function useSleepingSweepRetention(
  args: SweepActivityInputs & {
    enabled: boolean
    worktreesByRepo: Record<string, Worktree[]>
    /** Workspaces startup has yet to reattach; empty once the session is ready. */
    restoringWorktreeIds: readonly string[]
  }
): ReadonlySet<string> | undefined {
  const {
    enabled,
    worktreesByRepo,
    restoringWorktreeIds,
    tabsByWorktree,
    ptyIdsByTabId,
    worktreeIdsWithLivePty,
    browserTabsByWorktree,
    worktreeIdsWithLiveAgent,
    worktreeIdsWithStructuredChat
  } = args
  const committedStateRef = useRef(createSleepingSweepRetentionState())
  const [graceTick, setGraceTick] = useState(0)

  const pass = useMemo(() => {
    if (!enabled) {
      return DISABLED_RETENTION_PASS
    }
    // Why clone: an abandoned render must not start, prune or reset grace windows.
    const state = cloneSleepingSweepRetentionState(committedStateRef.current)
    const { retainedIds, nextExpiryInMs } = updateSleepingSweepRetention({
      state,
      candidateWorktreeIds: getIndexedAllWorktrees(worktreesByRepo).map((w) => w.id),
      isActive: (worktreeId) =>
        hasActiveWorkspaceActivity(
          worktreeId,
          tabsByWorktree,
          ptyIdsByTabId,
          browserTabsByWorktree,
          worktreeIdsWithLiveAgent,
          worktreeIdsWithStructuredChat,
          worktreeIdsWithLivePty
        ),
      // Why: an empty binding on a still-open tab is unverifiable; a deliberate sleep or a closed last tab is not.
      isUnverifiableGap: (worktreeId) =>
        !hasWorktreeSleepIntent(worktreeId) && (tabsByWorktree?.[worktreeId]?.length ?? 0) > 0,
      // oxlint-disable-next-line react/purity -- Grace windows need wall time; the agent epoch sample stalls between bumps.
      nowMs: recomputeOn([graceTick], () => Date.now())
    })
    // Why: startup's not-yet-reattached tabs were never seen live, so they earn no grace and would flash out (#46997).
    const restoringIds = restoringWorktreeIds.every(isRestoringWorktreeAwake)
      ? restoringWorktreeIds
      : restoringWorktreeIds.filter(isRestoringWorktreeAwake)
    return { retainedIds, nextExpiryInMs, state, restoringIds }
  }, [
    enabled,
    restoringWorktreeIds,
    graceTick,
    worktreesByRepo,
    tabsByWorktree,
    ptyIdsByTabId,
    worktreeIdsWithLivePty,
    browserTabsByWorktree,
    worktreeIdsWithLiveAgent,
    worktreeIdsWithStructuredChat
  ])

  const retainedIds = useMemo(
    () =>
      pass.retainedIds === undefined || pass.restoringIds.length === 0
        ? pass.retainedIds
        : new Set([...pass.retainedIds, ...pass.restoringIds]),
    [pass.retainedIds, pass.restoringIds]
  )

  useEffect(() => {
    committedStateRef.current = pass.state ?? createSleepingSweepRetentionState()
    committedRetainedIds = retainedIds ?? NO_RETAINED_IDS
    return () => {
      committedRetainedIds = NO_RETAINED_IDS
    }
  }, [pass.state, retainedIds])

  // Wake at expiry or the final grace window would retain its row until an unrelated store write.
  const { nextExpiryInMs } = pass
  useEffect(() => {
    if (nextExpiryInMs === null) {
      return
    }
    const timer = setTimeout(() => setGraceTick((tick) => tick + 1), nextExpiryInMs)
    return () => clearTimeout(timer)
  }, [nextExpiryInMs])

  return retainedIds
}

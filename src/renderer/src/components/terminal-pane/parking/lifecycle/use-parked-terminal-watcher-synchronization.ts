import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from 'react'
import type { TerminalTab } from '../../../../../../shared/workspace-layout/terminal-tab-types'
import { useLatestHandler } from '@/lib/use-latest-handler'
import { syncParkedTerminalTabWatchers } from '../output-watchers/terminal-parked-tab-watchers'
import {
  disposeParkedTabWatchers,
  disposeParkedTerminalWatchersForWorktree
} from '../output-watchers/terminal-parked-watcher-registry'
import {
  subscribeTerminalParkingInputs,
  terminalParkingInputRevision
} from '../terminal-parking-input-events'

export function useTerminalParkingWorkspaceInputs(worktreeId: string) {
  const subscribe = useCallback(
    (listener: () => void) => subscribeTerminalParkingInputs(worktreeId, listener),
    [worktreeId]
  )
  const snapshot = useCallback(() => terminalParkingInputRevision(worktreeId), [worktreeId])
  const revision = useSyncExternalStore(subscribe, snapshot)
  return useMemo(() => ({ worktreeId, revision }), [worktreeId, revision])
}

export function useParkedTerminalWatcherSynchronization(args: {
  worktreeId: string
  terminalTabs: readonly TerminalTab[]
  parkedTabIds: ReadonlySet<string>
  parkedEquivalentMountTabIds?: ReadonlySet<string> | null
  /** Every live terminal tab of the worktree when this layer draws only some of its groups. */
  liveTabIds?: ReadonlySet<string> | null
}): void {
  const { worktreeId, terminalTabs, parkedTabIds, parkedEquivalentMountTabIds, liveTabIds } = args
  const inputs = useTerminalParkingWorkspaceInputs(worktreeId)
  // A group-scoped layer owns only the watchers of the tabs it synced; another layer owns the rest.
  const scopedSyncedTabIdsRef = useRef<readonly string[] | null>(null)
  useEffect(
    () => () => {
      const scopedSyncedTabIds = scopedSyncedTabIdsRef.current
      if (!scopedSyncedTabIds) {
        disposeParkedTerminalWatchersForWorktree(worktreeId)
        return
      }
      for (const tabId of scopedSyncedTabIds) {
        disposeParkedTabWatchers(tabId)
      }
    },
    [worktreeId]
  )
  // Not useEffectEvent: React 19.2 never refreshes it in memo() components, and our caller is memoized.
  const synchronize = useLatestHandler(() => {
    syncParkedTerminalTabWatchers({
      worktreeId,
      tabs: terminalTabs,
      parkedTabIds,
      restoreTitleOnStartTabIds: parkedEquivalentMountTabIds ?? undefined,
      liveTabIds: liveTabIds ?? undefined
    })
    scopedSyncedTabIdsRef.current = liveTabIds ? terminalTabs.map((tab) => tab.id) : null
  })
  useEffect(() => {
    synchronize()
  }, [parkedEquivalentMountTabIds, parkedTabIds, liveTabIds, inputs, synchronize])
}

import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import { selectWorktreeActivityStatus } from './use-worktree-activity-status'

const EMPTY_STATUSES = new Map<string, WorktreeStatus>()
const subscribeToNothing = (): (() => void) => () => {}
const getEmptyStatuses = (): Map<string, WorktreeStatus> => EMPTY_STATUSES
// Non-hook helpers so React Compiler does not treat Zustand store methods as bare hook references.
const getAppStoreState = (): AppState => useAppStore.getState()
const subscribeAppStore = (listener: () => void): (() => void) => useAppStore.subscribe(listener)

function selectStatusesForIds(worktreeIds: readonly string[]) {
  let previous = new Map<string, WorktreeStatus>()
  return (state: AppState) => {
    let next = previous
    for (const id of worktreeIds) {
      const status = selectWorktreeActivityStatus(state, id)
      if (next.get(id) !== status) {
        if (next === previous) {
          next = new Map(previous)
        }
        next.set(id, status)
      }
    }
    previous = next
    return next
  }
}

export function useWorktreeActivityStatuses(
  worktreeIds: readonly string[]
): Map<string, WorktreeStatus> {
  const active = worktreeIds.length > 0
  const selectStatuses = useMemo(
    () => (active ? selectStatusesForIds(worktreeIds) : null),
    [active, worktreeIds]
  )
  const getSnapshot = useCallback(
    () => (selectStatuses ? selectStatuses(getAppStoreState()) : EMPTY_STATUSES),
    [selectStatuses]
  )
  return useSyncExternalStore(
    active ? subscribeAppStore : subscribeToNothing,
    getSnapshot,
    getEmptyStatuses
  )
}

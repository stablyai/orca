import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import type { LineageChildRef } from '../../../../../../shared/sidebar-list/row-types'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { selectWorktreeActivityStatus } from './use-worktree-activity-status'

const EMPTY_STATUSES = new Map<string, WorktreeStatus>()
const subscribeToNothing = (): (() => void) => () => {}
const getEmptyStatuses = (): Map<string, WorktreeStatus> => EMPTY_STATUSES
// Non-hook helpers so React Compiler does not treat Zustand store methods as bare hook references.
const getAppStoreState = (): AppState => useAppStore.getState()
const subscribeAppStore = (listener: () => void): (() => void) => useAppStore.subscribe(listener)

/** The key `useHostScopedWorktreeActivityStatuses` files a workspace's status under. */
export function worktreeActivityKey(ref: LineageChildRef): string {
  return composeWorktreeHostIdentity(ref.hostId, ref.id)
}

function selectStatuses<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  read: (state: AppState, item: T) => WorktreeStatus
) {
  let previous = new Map<string, WorktreeStatus>()
  return (state: AppState) => {
    let next = previous
    for (const item of items) {
      const key = keyOf(item)
      const status = read(state, item)
      if (next.get(key) !== status) {
        if (next === previous) {
          next = new Map(previous)
        }
        next.set(key, status)
      }
    }
    previous = next
    return next
  }
}

const idKey = (id: string): string => id
const readById = (state: AppState, id: string): WorktreeStatus =>
  selectWorktreeActivityStatus(state, id)
// Each workspace on its own host, as its card reads itself: a same-ID twin's agents are not its own.
const readOnHost = (state: AppState, ref: LineageChildRef): WorktreeStatus =>
  selectWorktreeActivityStatus(state, ref.id, ref.hostId)

function useStatuses<T>(
  items: readonly T[],
  keyOf: (item: T) => string,
  read: (state: AppState, item: T) => WorktreeStatus
): Map<string, WorktreeStatus> {
  const active = items.length > 0
  const select = useMemo(
    () => (active ? selectStatuses(items, keyOf, read) : null),
    [active, items, keyOf, read]
  )
  const getSnapshot = useCallback(
    () => (select ? select(getAppStoreState()) : EMPTY_STATUSES),
    [select]
  )
  return useSyncExternalStore(
    active ? subscribeAppStore : subscribeToNothing,
    getSnapshot,
    getEmptyStatuses
  )
}

/** Statuses by bare worktree ID. */
export function useWorktreeActivityStatuses(
  worktreeIds: readonly string[]
): Map<string, WorktreeStatus> {
  return useStatuses(worktreeIds, idKey, readById)
}

/** Statuses by `worktreeActivityKey`, each read on its own host. */
export function useHostScopedWorktreeActivityStatuses(
  refs: readonly LineageChildRef[]
): Map<string, WorktreeStatus> {
  return useStatuses(refs, worktreeActivityKey, readOnHost)
}

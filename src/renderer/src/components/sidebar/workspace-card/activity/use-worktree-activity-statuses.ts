import { useCallback, useMemo, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'
import type { AppState } from '@/store/types'
import type { WorktreeStatus } from '../../../../../../shared/worktree/row-display/worktree-status-rollup'
import type { LineageChildRef } from '../../../../../../shared/sidebar-list/row-types'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import {
  getArchivedPanes,
  selectWorktreeActivityStatus,
  subscribeWorktreeActivity,
  worktreeActivityFields,
  type WorktreeActivityInputs
} from './use-worktree-activity-status'
import { subscribeToNothing } from '#shared/collections/subscribe-to-nothing'

const EMPTY_STATUSES = new Map<string, WorktreeStatus>()
const getEmptyStatuses = (): Map<string, WorktreeStatus> => EMPTY_STATUSES
// Non-hook helper so React Compiler does not treat Zustand store methods as bare hook references.
const getAppStoreState = (): AppState => useAppStore.getState()

/** The key `useHostScopedWorktreeActivityStatuses` files a workspace's status under. */
export function worktreeActivityKey(ref: LineageChildRef): string {
  return composeWorktreeHostIdentity(ref.hostId, ref.id)
}

const nonAgentFields = worktreeActivityFields.filter((key) => key !== 'agentStatusByPaneKey')

type Target = string | LineageChildRef
const workspaceOf = (item: Target): string => (typeof item === 'string' ? item : item.id)

type ActivityUpdate = {
  current: WeakRef<WorktreeActivityInputs>
  previous?: WeakRef<WorktreeActivityInputs>
  cursor: number
  archivedPanes: ReturnType<typeof getArchivedPanes>
  changed: ReadonlySet<string> | null
}
let latest: ActivityUpdate | undefined

// All lists share one journal read. Missing history or a change outside the projection means a full read.
function activityUpdate(state: WorktreeActivityInputs): ActivityUpdate {
  const old = latest?.current.deref()
  const journal = state.agentStatusByPaneKey.projection.worktreeChanges
  const archivedPanes = getArchivedPanes()
  const sameArchived = latest?.archivedPanes === archivedPanes
  if (latest && old === state && sameArchived && latest.cursor === journal.cursor()) {
    return latest
  }
  let changed =
    latest &&
    old &&
    old.agentStatusByPaneKey.projection.worktreeChanges === journal &&
    nonAgentFields.every((field) => old[field] === state[field])
      ? journal.since(latest.cursor)
      : null
  if (latest && changed && !sameArchived) {
    const affected = new Set(changed)
    const before = latest.archivedPanes
    for (const id of before.keys()) {
      if (!archivedPanes.has(id)) {
        affected.add(id)
      }
    }
    for (const [id, keys] of archivedPanes) {
      if (keys !== before.get(id)) {
        affected.add(id)
      }
    }
    changed = affected
  }
  latest = {
    current: new WeakRef(state),
    previous: latest?.current,
    cursor: journal.cursor(),
    archivedPanes,
    changed
  }
  return latest
}

function selectStatuses<T extends Target>(
  items: readonly T[],
  keyOf: (item: T) => string,
  read: (state: WorktreeActivityInputs, item: T) => WorktreeStatus
) {
  let previous = new Map<string, WorktreeStatus>()
  let seen: WeakRef<WorktreeActivityInputs> | undefined
  let byId: Map<string, T[]> | undefined
  return (state: WorktreeActivityInputs) => {
    const revision = activityUpdate(state)
    if (seen === revision.current) {
      return previous
    }
    const changed = seen === revision.previous ? revision.changed : null
    let next = previous
    const update = (item: T): void => {
      const key = keyOf(item)
      const status = read(state, item)
      if (next.get(key) !== status) {
        if (next === previous) {
          next = new Map(previous)
        }
        next.set(key, status)
      }
    }
    if (!changed || changed.size >= items.length) {
      for (const item of items) {
        if (!changed || changed.has(workspaceOf(item))) {
          update(item)
        }
      }
    } else if (changed.size) {
      byId ??= Map.groupBy(items, (item) => workspaceOf(item))
      for (const id of changed) {
        byId.get(id)?.forEach(update)
      }
    }
    seen = revision.current
    previous = next
    return next
  }
}

const idKey = (id: string): string => id
// Each workspace on its own host, as its card reads itself: a same-ID twin's agents are not its own.
const readOnHost = (state: WorktreeActivityInputs, ref: LineageChildRef): WorktreeStatus =>
  selectWorktreeActivityStatus(state, ref.id, ref.hostId)

function useStatuses<T extends Target>(
  items: readonly T[],
  keyOf: (item: T) => string,
  read: (state: WorktreeActivityInputs, item: T) => WorktreeStatus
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
    active ? subscribeWorktreeActivity : subscribeToNothing,
    getSnapshot,
    getEmptyStatuses
  )
}

/** A custom reader may only read agent rows for the given workspace. */
export function useWorktreeActivityStatuses(
  worktreeIds: readonly string[],
  read: (state: WorktreeActivityInputs, id: string) => WorktreeStatus = selectWorktreeActivityStatus
): Map<string, WorktreeStatus> {
  return useStatuses(worktreeIds, idKey, read)
}

/** Statuses by `worktreeActivityKey`, each read on its own host. */
export function useHostScopedWorktreeActivityStatuses(
  refs: readonly LineageChildRef[]
): Map<string, WorktreeStatus> {
  return useStatuses(refs, worktreeActivityKey, readOnHost)
}

import type { Worktree } from '../../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../../shared/worktree/host-qualified-identity'
import { getDeleteStateForWorktreeHost } from '@/components/sidebar/workspace-actions/deletion/worktree-delete-state-host-match'
import { useAppStore } from '../../../store/index'
import { UNFINISHED_WORKTREE_REMOVAL_ERROR } from '../../../../../shared/worktree/removal/removal'
import { settleHostWorktreeRemovals } from '../../../store/slices/worktrees/teardown/host-worktree-removal-state'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'

type HostMarkedRow = Pick<Worktree, 'id' | 'hostId'>
type AppStoreApi = Pick<typeof useAppStore, 'getState' | 'setState'>

// Track only host-marker delete state; locally initiated flows retain their own state.
const hostMarkedDeleteStates = new Map<string, HostMarkedRow>()
// Errors this bridge set from a row's `removalError`, cleared once the host stops listing it failed.
const hostFailedDeleteStates = new Map<string, HostMarkedRow & { error: string }>()

function deleteStateKey(row: HostMarkedRow): string {
  return row.hostId ? getWorktreeHostIdentity(row) : row.id
}

function showDeleteError(store: AppStoreApi, row: HostMarkedRow, error: string): void {
  store.setState((s) => ({
    deleteStateByWorktreeId: {
      ...s.deleteStateByWorktreeId,
      [deleteStateKey(row)]: {
        isDeleting: false,
        ...(row.hostId ? { executionHostId: row.hostId } : {}),
        error,
        canForceDelete: false,
        forceDeleteReason: null
      }
    }
  }))
}

type TrackedDeleteState = ReturnType<typeof useAppStore.getState>['deleteStateByWorktreeId'][string]

// Remove exactly the key this bridge tracked: re-resolving by id could reach another attempt's row.
function clearTrackedDeleteState(
  store: AppStoreApi,
  key: string,
  stillClearable: (state: TrackedDeleteState) => boolean
): void {
  store.setState((s) => {
    const current = s.deleteStateByWorktreeId[key]
    if (!current || !stillClearable(current)) {
      return s
    }
    const next = { ...s.deleteStateByWorktreeId }
    delete next[key]
    return { deleteStateByWorktreeId: next }
  })
}

function showHostFailure(store: AppStoreApi, row: Worktree & { removalError: string }): void {
  hostFailedDeleteStates.set(deleteStateKey(row), {
    id: row.id,
    hostId: row.hostId,
    error: row.removalError
  })
  showDeleteError(store, row, row.removalError)
}

/** Mirror host removal markers into Deleting/error cards: disappearing rows finished, while unmarked returns did not; retain reported errors until retry. */
export function reconcileHostWorktreeRemovals(store: AppStoreApi = useAppStore): void {
  settleHostWorktreeRemovals()
  const worktreesByRepo = selectWorktreesByRepo(store.getState())
  let trackedIds: Set<string> | undefined
  if (hostFailedDeleteStates.size > 0 || hostMarkedDeleteStates.size > 0) {
    trackedIds = new Set<string>()
    for (const shown of hostFailedDeleteStates.values()) {
      trackedIds.add(shown.id)
    }
    for (const row of hostMarkedDeleteStates.values()) {
      trackedIds.add(row.id)
    }
  }
  let listed: Map<string, Worktree> | undefined
  let flaggedIds: Set<string> | undefined
  for (const repoId in worktreesByRepo) {
    if (!Object.hasOwn(worktreesByRepo, repoId)) {
      continue
    }
    for (const row of worktreesByRepo[repoId]) {
      const flagged = Boolean(row.removalError || row.removing)
      if (!flagged && !trackedIds?.has(row.id) && !flaggedIds?.has(row.id)) {
        continue
      }
      listed ??= new Map()
      listed.set(deleteStateKey(row), row)
      if (flagged) {
        flaggedIds ??= new Set()
        flaggedIds.add(row.id)
      }
    }
  }
  if (!listed && hostFailedDeleteStates.size === 0 && hostMarkedDeleteStates.size === 0) {
    return
  }
  for (const [key, shown] of hostFailedDeleteStates) {
    const row = listed?.get(key)
    if (row?.removalError === shown.error && !row.removing) {
      continue
    }
    hostFailedDeleteStates.delete(key)
    // Only a bridge-written row is ours to clear; an attempt-owned row with the same text is not.
    clearTrackedDeleteState(
      store,
      key,
      (current) =>
        current.attemptId === undefined && !current.isDeleting && current.error === shown.error
    )
  }
  const state = store.getState()
  const marked: HostMarkedRow[] = []
  if (listed) {
    for (const [key, row] of listed) {
      if (!row.removalError && !row.removing) {
        continue
      }
      const current = getDeleteStateForWorktreeHost(row, state.deleteStateByWorktreeId)
      if (row.removalError && !row.removing) {
        if (!current && !hostMarkedDeleteStates.has(key)) {
          showHostFailure(store, { ...row, removalError: row.removalError })
        }
        continue
      }
      if (!row.removing || hostMarkedDeleteStates.has(key)) {
        continue
      }
      // A stale removing listing must not overwrite an attempt's row, live or finished with its refusal.
      if (current?.attemptId !== undefined || (current?.isDeleting && current.phase !== 'queued')) {
        continue
      }
      hostMarkedDeleteStates.set(key, { id: row.id, hostId: row.hostId })
      marked.push({ id: row.id, hostId: row.hostId })
    }
  }
  if (marked.length > 0) {
    state.markWorktreesDeleting(marked)
  }
  for (const [key, row] of hostMarkedDeleteStates) {
    const listedRow = listed?.get(key)
    if (listedRow?.removing) {
      continue
    }
    hostMarkedDeleteStates.delete(key)
    const current = store.getState().deleteStateByWorktreeId[key]
    if (!current?.isDeleting) {
      continue
    }
    // A missing row may be catalog loss; only the owning attempt's own reply settles its row.
    if (current.attemptId !== undefined) {
      continue
    }
    if (!listedRow) {
      clearTrackedDeleteState(
        store,
        key,
        (tracked) => tracked.attemptId === undefined && tracked.isDeleting
      )
    } else if (listedRow.removalError) {
      showHostFailure(store, { ...listedRow, removalError: listedRow.removalError })
    } else {
      showDeleteError(store, row, UNFINISHED_WORKTREE_REMOVAL_ERROR)
    }
  }
}

export function registerBackgroundWorktreeRemovalBridge(unsubs: (() => void)[]): void {
  let previousRows = selectWorktreesByRepo(useAppStore.getState())
  let previousDetected = selectDetectedWorktreesByRepo(useAppStore.getState())
  unsubs.push(
    useAppStore.subscribe((state) => {
      if (
        selectWorktreesByRepo(state) === previousRows &&
        selectDetectedWorktreesByRepo(state) === previousDetected
      ) {
        return
      }
      previousRows = selectWorktreesByRepo(state)
      previousDetected = selectDetectedWorktreesByRepo(state)
      reconcileHostWorktreeRemovals()
    })
  )
}

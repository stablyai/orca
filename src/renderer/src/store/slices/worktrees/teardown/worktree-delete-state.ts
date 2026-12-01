import type { WorktreeDeleteState, WorktreeDeleteStateTarget } from './worktree-delete-state-types'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '../../../../../../shared/worktree/id'
import type { WorktreeCatalogVersion } from '../../../../../../shared/worktree/catalog/catalog-version'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import { appliedWorktreeCatalogVersionPatch } from '../listing/worktree-catalog-version-state'

type DeleteStateKeyState = Parameters<typeof findKnownWorktreeById>[0]

/** The one key every delete-state write uses: the identity the sidebar card for that row reads. */
export function getWorktreeDeleteStateKey(
  state: DeleteStateKeyState,
  worktreeId: string,
  executionHostId?: ExecutionHostId | null
): string {
  if (!executionHostId) {
    return worktreeId
  }
  // Why: a card whose record carries no host reads the bare id, even when the caller names its host.
  const record = findKnownWorktreeById(state, worktreeId, executionHostId)
  return record && !record.hostId
    ? worktreeId
    : composeWorktreeHostIdentity(executionHostId, worktreeId)
}

function getDeleteStateTargetKey(
  state: DeleteStateKeyState,
  target: string | WorktreeDeleteStateTarget
): string {
  return typeof target === 'string'
    ? target
    : getWorktreeDeleteStateKey(state, target.id, target.hostId)
}

function getDeleteStateTargetHostId(
  target: string | WorktreeDeleteStateTarget
): ExecutionHostId | undefined {
  return typeof target === 'string' ? undefined : target.hostId
}

export function removeDeleteStatesForWorktreeIds(
  states: Readonly<Record<string, WorktreeDeleteState>>,
  worktreeIds: ReadonlySet<string>
): Record<string, WorktreeDeleteState> {
  const next = { ...states }
  for (const [key, state] of Object.entries(states)) {
    for (const worktreeId of worktreeIds) {
      if (
        key === worktreeId ||
        (state.executionHostId != null &&
          key === composeWorktreeHostIdentity(state.executionHostId, worktreeId))
      ) {
        delete next[key]
        break
      }
    }
  }
  return next
}
export function createMarkWorktreesDeleting(
  set: WorktreeSliceSet,
  _get: WorktreeSliceGet
): WorktreeSlice['markWorktreesDeleting'] {
  return (worktrees) => {
    if (worktrees.length === 0) {
      return
    }
    set((s) => {
      const nextDeleteState = { ...s.deleteStateByWorktreeId }
      let changed = false
      for (const [key, target] of new Map(
        worktrees.map((item) => [getDeleteStateTargetKey(s, item), item])
      )) {
        const executionHostId = getDeleteStateTargetHostId(target)
        const current = nextDeleteState[key]
        // Phase-aware: a queued row must still be promoted to deleting.
        if (
          current?.isDeleting &&
          current.phase === 'deleting' &&
          current.error === null &&
          !current.canForceDelete
        ) {
          continue
        }
        nextDeleteState[key] = {
          isDeleting: true,
          phase: 'deleting',
          ...(executionHostId ? { executionHostId } : {}),
          error: null,
          canForceDelete: false,
          forceDeleteReason: null
        }
        changed = true
      }
      return changed ? { deleteStateByWorktreeId: nextDeleteState } : s
    })
  }
}

export function createMarkWorktreesQueuedForDeletion(
  set: WorktreeSliceSet,
  _get: WorktreeSliceGet
): WorktreeSlice['markWorktreesQueuedForDeletion'] {
  return (worktrees) => {
    if (worktrees.length === 0) {
      return
    }
    set((s) => {
      const nextDeleteState = { ...s.deleteStateByWorktreeId }
      let changed = false
      for (const [key, target] of new Map(
        worktrees.map((item) => [getDeleteStateTargetKey(s, item), item])
      )) {
        const executionHostId = getDeleteStateTargetHostId(target)
        const current = nextDeleteState[key]
        if (current?.isDeleting && current.error === null && !current.canForceDelete) {
          continue
        }
        nextDeleteState[key] = {
          isDeleting: true,
          phase: 'queued',
          ...(executionHostId ? { executionHostId } : {}),
          error: null,
          canForceDelete: false,
          forceDeleteReason: null
        }
        changed = true
      }
      return changed ? { deleteStateByWorktreeId: nextDeleteState } : s
    })
  }
}

export function createClearWorktreeDeleteState(
  set: WorktreeSliceSet,
  _get: WorktreeSliceGet
): WorktreeSlice['clearWorktreeDeleteState'] {
  return (worktreeId, executionHostId) => {
    set((s) => {
      const key = getWorktreeDeleteStateKey(s, worktreeId, executionHostId)
      if (!s.deleteStateByWorktreeId[key]) {
        return s
      }
      const next = { ...s.deleteStateByWorktreeId }
      delete next[key]
      return { deleteStateByWorktreeId: next }
    })
  }
}

const inFlightReplacementRefreshes = new Map<string, boolean>()

function scheduleReplacementWorktreeRefresh(
  get: WorktreeSliceGet,
  repoId: string,
  refreshHostId: ExecutionHostId | undefined
): void {
  const key = `${repoId}\0${refreshHostId ?? ''}`
  if (inFlightReplacementRefreshes.has(key)) {
    inFlightReplacementRefreshes.set(key, true)
    return
  }
  inFlightReplacementRefreshes.set(key, false)
  const run = (): void => {
    let refresh: Promise<boolean>
    try {
      refresh = get().fetchWorktrees(repoId, {
        ...(refreshHostId ? { executionHostId: refreshHostId } : {}),
        suppressRemoteLineageRefresh: true
      })
    } catch {
      inFlightReplacementRefreshes.delete(key)
      return
    }
    void Promise.resolve(refresh)
      .catch(() => {})
      .finally(() => {
        if (inFlightReplacementRefreshes.get(key) === true) {
          inFlightReplacementRefreshes.set(key, false)
          run()
        } else {
          inFlightReplacementRefreshes.delete(key)
        }
      })
  }
  run()
}

/** Clear deleting state, fence older catalog listings, and coalesce a refresh when a replacement checkout occupies the path. */
export function keepReplaced(
  set: WorktreeSliceSet,
  get: WorktreeSliceGet,
  worktreeId: string,
  deleteStateKey: string,
  refreshHostId: ExecutionHostId | undefined,
  catalogVersion?: WorktreeCatalogVersion
): { ok: true; replacementCheckoutAtPath: true } {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  set((s) => {
    const versionPatch =
      refreshHostId && catalogVersion
        ? appliedWorktreeCatalogVersionPatch(s, repoId, refreshHostId, catalogVersion)
        : {}
    const hasDeleteState = Boolean(s.deleteStateByWorktreeId[deleteStateKey])
    if (!hasDeleteState && !versionPatch.worktreeCatalogVersionByRepoHost) {
      return s
    }
    if (!hasDeleteState) {
      return versionPatch
    }
    const next = { ...s.deleteStateByWorktreeId }
    delete next[deleteStateKey]
    return { ...versionPatch, deleteStateByWorktreeId: next }
  })
  scheduleReplacementWorktreeRefresh(get, repoId, refreshHostId)
  return { ok: true, replacementCheckoutAtPath: true }
}

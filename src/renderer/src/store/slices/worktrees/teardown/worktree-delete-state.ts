import type { WorktreeDeleteState, WorktreeDeleteStateTarget } from './worktree-delete-state-types'
import type { WorktreeSlice } from '../worktree-slice-contract'
import type { WorktreeSliceGet, WorktreeSliceSet } from '../listing/worktree-slice-types'
import {
  composeWorktreeHostIdentity,
  getWorktreeIdFromHostIdentity,
  isWorktreeHostIdentity
} from '../../../../../../shared/worktree/host-qualified-identity'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { findKnownWorktreeById } from '../listing/detected-worktree-meta'
import {
  keptForCheckoutAtPath,
  type KeptForCheckoutAtPath,
  type RemoveWorktreeResult
} from '../../../../../../shared/worktree/create-types'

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
  states: Readonly<Record<string, WorktreeDeleteState>> | undefined,
  worktreeIds: ReadonlySet<string>
): Record<string, WorktreeDeleteState> {
  if (!states) {
    return {}
  }
  let next: Record<string, WorktreeDeleteState> | null = null
  for (const [key, state] of Object.entries(states)) {
    const bareId = isWorktreeHostIdentity(key) ? getWorktreeIdFromHostIdentity(key) : key
    const matchesHostKey =
      state.executionHostId != null &&
      worktreeIds.has(bareId) &&
      key === composeWorktreeHostIdentity(state.executionHostId, bareId)
    if (
      worktreeIds.has(key) ||
      matchesHostKey ||
      (isWorktreeHostIdentity(key) && worktreeIds.has(bareId))
    ) {
      next ??= { ...states }
      delete next[key]
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unchanged read-only record returned as-is to preserve identity.
  return next ?? (states as Record<string, WorktreeDeleteState>)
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

/** A kept checkout path keeps its row; only clear the pending deletion state. */
export function keepReplaced(
  set: WorktreeSliceSet,
  deleteStateKey: string,
  kept: Pick<RemoveWorktreeResult, 'replacementCheckoutUnconfirmed'>
): { ok: true } & KeptForCheckoutAtPath {
  set((s) => {
    if (!s.deleteStateByWorktreeId[deleteStateKey]) {
      return s
    }
    const next = { ...s.deleteStateByWorktreeId }
    delete next[deleteStateKey]
    return { deleteStateByWorktreeId: next }
  })
  return { ok: true, ...keptForCheckoutAtPath(kept) }
}

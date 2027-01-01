import { isCrossStoreWorkspaceLineage } from '#shared/worktree/lineage/cross-store-lineage-records'
import type { WorkspaceBotOwner } from '#shared/worktree/types'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { peekWorktreeMetaForHost } from '../worktree-metadata/worktree-identity-metadata'
import type { HostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import type { WorktreeLineage, WorkspaceLineage } from '#shared/worktree/lineage-types'
import { worktreeWorkspaceKey, type WorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { StoreRuntimeState } from '../store-runtime-state'
import {
  assertPersistedLineageAcyclic,
  admitPersistedLineageWrite,
  createLineageProjectLookup,
  effectiveLineagePolicy,
  projectLineageAllowed
} from '#shared/workspace-lineage-policy'
import {
  folderParentDefeatsInferredParent,
  toWorkspaceLineageRow
} from '#shared/worktree/lineage/worktree-lineage-workspace-row'

export function projectWorktreeLineage(
  state: StoreRuntimeState['state'],
  worktreeId: string
): WorktreeLineage | undefined {
  const row = state.worktreeLineageById[worktreeId]
  if (
    folderParentDefeatsInferredParent(
      row,
      state.workspaceLineageByChildKey[worktreeWorkspaceKey(worktreeId)]
    )
  ) {
    return undefined
  }
  return row && projectLineageAllowed(state, toWorkspaceLineageRow(row)) ? row : undefined
}

export function projectAllWorktreeLineage(
  state: StoreRuntimeState['state']
): Record<string, WorktreeLineage> {
  const restricted = effectiveLineagePolicy(state) === 'same-project'
  const lookup = restricted ? createLineageProjectLookup(state) : undefined
  const rows = Object.entries(state.worktreeLineageById)
  const projected = rows.filter(
    ([id, row]) =>
      row != null &&
      !folderParentDefeatsInferredParent(
        row,
        state.workspaceLineageByChildKey[worktreeWorkspaceKey(id)]
      ) &&
      (!restricted || projectLineageAllowed(state, toWorkspaceLineageRow(row), lookup))
  )
  return projected.length === rows.length
    ? state.worktreeLineageById
    : Object.fromEntries(projected)
}

export function projectWorkspaceLineage(
  state: StoreRuntimeState['state'],
  key: WorkspaceKey
): WorkspaceLineage | undefined {
  const row = state.workspaceLineageByChildKey[key]
  return row && projectLineageAllowed(state, row) ? row : undefined
}

export function projectAllWorkspaceLineage(
  state: StoreRuntimeState['state']
): Record<WorkspaceKey, WorkspaceLineage> {
  if (effectiveLineagePolicy(state) !== 'same-project') {
    return state.workspaceLineageByChildKey
  }
  const lookup = createLineageProjectLookup(state)
  return Object.fromEntries(
    Object.entries(state.workspaceLineageByChildKey).filter(([, row]) =>
      projectLineageAllowed(state, row, lookup)
    )
  )
}

export function writeWorktreeParent(
  state: StoreRuntimeState['state'],
  target: HostWorktreeTarget,
  lineage: WorktreeLineage
): boolean {
  const row = toWorkspaceLineageRow(lineage)
  if (!admitPersistedLineageWrite(state, row, target.hostId)) {
    return false
  }
  state.worktreeLineageById[target.id] = lineage
  // A child has at most one parent record; the workspace row mirrors this link.
  state.workspaceLineageByChildKey[row.childWorkspaceKey] = row
  delete state.crossStoreLineageByChildKey?.[worktreeWorkspaceKey(target.id)]

  return true
}

export function writeWorkspaceParent(
  state: StoreRuntimeState['state'],
  lineage: WorkspaceLineage
): boolean {
  if (!admitPersistedLineageWrite(state, lineage)) {
    return false
  }
  state.workspaceLineageByChildKey[lineage.childWorkspaceKey] = lineage
  delete state.crossStoreLineageByChildKey?.[lineage.childWorkspaceKey]
  return true
}

export function clearWorktreeParent(state: StoreRuntimeState['state'], id: string) {
  delete state.worktreeLineageById[id]
  delete state.workspaceLineageByChildKey[worktreeWorkspaceKey(id)]
  delete state.crossStoreLineageByChildKey?.[worktreeWorkspaceKey(id)]
}

// A fresh placement row invalidates the receipt, even when the new parent has the same key.
export class WorkspaceHandovers {
  private readonly handovers = new WeakMap<
    object,
    { id: string; hostId: ExecutionHostId; restore: () => boolean }
  >()

  capture(
    runtime: Pick<StoreRuntimeState, 'state'>,
    target: HostWorktreeTarget,
    instance: string,
    id: string,
    save: (owner: WorkspaceBotOwner | undefined) => void
  ) {
    const { state } = runtime
    const key = worktreeWorkspaceKey(target.id)
    const owner = () => peekWorktreeMetaForHost(runtime, target.id, target.hostId)?.botOwner
    const previousOwner = owner()
    const original = state.worktreeLineageById[target.id]
    const folder = state.workspaceLineageByChildKey[key]
    const remote = state.crossStoreLineageByChildKey?.[key]
    return () => {
      const temporaryOwner = owner()
      const current = state.workspaceLineageByChildKey[key]
      const cross = state.crossStoreLineageByChildKey?.[key]
      const local = state.worktreeLineageById[target.id]
      const row = current ?? cross
      if (!row || typeof row !== 'object') {
        return
      }
      const previous = folder ?? remote
      if (previous && typeof previous === 'object') {
        this.handovers.delete(previous)
      }
      this.handovers.set(row, {
        id,
        hostId: target.hostId,
        restore: () => {
          if (
            runtime.state !== state ||
            owner() !== temporaryOwner ||
            peekWorktreeMetaForHost(runtime, target.id, target.hostId)?.instanceId !== instance ||
            state.worktreeLineageById[target.id] !== local ||
            state.workspaceLineageByChildKey[key] !== current ||
            state.crossStoreLineageByChildKey?.[key] !== cross
          ) {
            return false
          }
          const edge = original ? toWorkspaceLineageRow(original) : folder
          if (edge) {
            if (
              edge.parentInstanceId &&
              !createLineageProjectLookup(state)(
                edge.parentWorkspaceKey,
                edge.parentInstanceId,
                target.hostId
              )
            ) {
              return false
            }
            assertPersistedLineageAcyclic(state, edge, target.hostId)
          }
          clearWorktreeParent(state, target.id)
          if (original) {
            state.worktreeLineageById[target.id] = original
          }
          if (folder) {
            state.workspaceLineageByChildKey[key] = folder
          }
          if (remote !== undefined) {
            state.crossStoreLineageByChildKey ??= {}
            state.crossStoreLineageByChildKey[key] = remote
          }
          save(previousOwner)
          return true
        }
      })
    }
  }

  restore(state: StoreRuntimeState['state'], target: HostWorktreeTarget, id: string): boolean {
    const key = worktreeWorkspaceKey(target.id)
    const row = state.workspaceLineageByChildKey[key] ?? state.crossStoreLineageByChildKey?.[key]
    if (!row || typeof row !== 'object') {
      return false
    }
    const receipt = this.handovers.get(row)
    if (!receipt || receipt.id !== id || receipt.hostId !== target.hostId) {
      return false
    }
    this.handovers.delete(row)
    return receipt.restore()
  }
}

// Removal guards and cleanup holds must see parents hidden by the current display policy.
export function savedLineageReader(
  state: StoreRuntimeState['state'],
  options?: { skipMalformed: boolean }
) {
  return {
    getCrossStoreWorkspaceLineage: (key: WorkspaceKey) => {
      const row = state.crossStoreLineageByChildKey?.[key]
      return isCrossStoreWorkspaceLineage(row) && row.childWorkspaceKey === key ? row : undefined
    },
    getWorktreeLineage: (id: string) => state.worktreeLineageById[id],
    getWorkspaceLineage: (key: WorkspaceKey): WorkspaceLineage | undefined =>
      state.workspaceLineageByChildKey[key],
    getAllWorkspaceLineage: () => state.workspaceLineageByChildKey,
    getAllWorktreeLineage: () =>
      !options?.skipMalformed
        ? state.worktreeLineageById
        : Object.fromEntries(
            Object.entries(state.worktreeLineageById).filter(([, row]) => row != null)
          )
  }
}

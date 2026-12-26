import type { HostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import type { WorktreeLineage, WorkspaceLineage } from '../../../../shared/worktree/lineage-types'
import {
  worktreeWorkspaceKey,
  type WorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { StoreRuntimeState } from '../store-runtime-state'
import {
  admitPersistedLineageWrite,
  createLineageProjectLookup,
  getWorkspaceLineagePolicy,
  projectLineageAllowed
} from '../../../../shared/workspace-lineage-policy'
import { toWorkspaceLineageRow } from '../../../../shared/worktree/lineage/worktree-lineage-workspace-row'
import { folderParentDefeatsInferredParent } from './folder-parent-lineage-persistence'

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
  const restricted = getWorkspaceLineagePolicy(state.settings) === 'same-project'
  const lookup = restricted ? createLineageProjectLookup(state) : undefined
  const rows = Object.entries(state.worktreeLineageById)
  const projected = rows.filter(
    ([id, row]) =>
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
  if (getWorkspaceLineagePolicy(state.settings) !== 'same-project') {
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

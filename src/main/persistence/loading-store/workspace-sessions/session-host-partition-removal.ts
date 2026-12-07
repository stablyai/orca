import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { noteSlicedSessionPatch } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { HostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { invalidateLocalWorktreeMetadataPruneInputs } from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'
import { isWslMoveWorkspaceSessionFrozen } from '../../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import {
  removeWorkspaceSessionOwners,
  workspaceSessionPartitionIdsFor,
  type WorkspaceSessionOwnerRemovalOptions
} from '../../restoring-sessions/session-owner-removal'
import { type WriteSchedulingOperations, scheduleSave } from '../profile-writing/write-scheduling'
import type { StoreRuntimeState } from '../store-runtime-state'
import { forgetHeldWorktrees } from './held-layouts'
import { noteRuntimeTopologyChange } from './runtime-partition-topology-fence'
import { storePartitionSession } from './teammate-tab-list-stamp'

export type SessionPartitionRemovalContext = {
  runtime: Pick<StoreRuntimeState, 'state' | 'heldLayouts'>
  scheduling: WriteSchedulingOperations
  hasPersistedSession(hostId: WorkspaceSessionPartitionId): boolean
  getWorkspaceSession(hostId: WorkspaceSessionPartitionId): PersistedState['workspaceSession']
}

export function groupTargetsBySessionPartition(
  targets: readonly HostWorktreeTarget[]
): Map<WorkspaceSessionPartitionId, Set<string>> {
  const keysByPartition = new Map<WorkspaceSessionPartitionId, Set<string>>()
  for (const target of targets) {
    for (const resolved of workspaceSessionPartitionIdsFor(target.id, target.hostId)) {
      let keys = keysByPartition.get(resolved)
      if (!keys) {
        keys = new Set()
        keysByPartition.set(resolved, keys)
      }
      keys.add(target.id)
    }
  }
  return keysByPartition
}

export function removeSessionOwnersInPartition(
  context: SessionPartitionRemovalContext,
  worktreeIds: Iterable<string>,
  resolved: WorkspaceSessionPartitionId,
  options: WorkspaceSessionOwnerRemovalOptions = {}
): void {
  if (!context.hasPersistedSession(resolved)) {
    return
  }
  const ownerKeys = new Set<string>()
  for (const worktreeId of worktreeIds) {
    // A paused WSL move keeps its local rows for a downgrade.
    if (resolved === LOCAL_EXECUTION_HOST_ID && isWslMoveWorkspaceSessionFrozen(worktreeId)) {
      continue
    }
    ownerKeys.add(worktreeId)
  }
  if (ownerKeys.size === 0) {
    return
  }
  const { runtime, scheduling } = context
  const domains = [
    resolved === LOCAL_EXECUTION_HOST_ID ? 'workspaceSession' : 'workspaceSessionsByHostId'
  ]
  const forgot = forgetHeldWorktrees(runtime, resolved, ownerKeys)
  const current = context.getWorkspaceSession(resolved)
  const advanceTerminalTopologyRevision = options.advanceTerminalTopologyRevision ?? true
  const shouldAdvanceFor =
    typeof advanceTerminalTopologyRevision === 'function'
      ? advanceTerminalTopologyRevision
      : () => advanceTerminalTopologyRevision
  const session = removeWorkspaceSessionOwners(current, ownerKeys, {
    advanceTerminalTopologyRevision
  })
  for (const worktreeId of ownerKeys) {
    if (shouldAdvanceFor(worktreeId)) {
      noteRuntimeTopologyChange(runtime, resolved, worktreeId)
    }
  }
  if (!session) {
    // A lone chooser has no saved record: the save still tells the layout its workspace went.
    return forgot ? scheduleSave(scheduling, domains, resolved) : undefined
  }
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    noteSlicedSessionPatch(current, session, [...ownerKeys])
  }
  // Releasing session ownership may unblock metadata pruning; no other signal covers this write.
  invalidateLocalWorktreeMetadataPruneInputs('session-owner-removed')
  if (resolved === LOCAL_EXECUTION_HOST_ID) {
    runtime.state.workspaceSession = session
  } else {
    // Whole-workspace drop clears the owner's stamp; do not re-stamp the removed key.
    storePartitionSession(runtime.state, resolved, session, { stampTeammateTabList: false })
  }
  scheduleSave(scheduling, domains, resolved)
}

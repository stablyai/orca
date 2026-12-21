import { invalidateWorktreeMetaStructureIndex } from '../worktree-metadata/worktree-meta-structure-index'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { workspaceSessionPartitionHostId as workspaceSessionOwnerPartitionForHost } from '../../../../shared/workspace-session/workspace-session-partition-owner'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { composeWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { worktreeMetaHostFor } from '../../../../shared/worktree/metadata/local-only-worktree-meta-ids'
import { invalidateLocalWorktreeMetadataPruneInputsForOwners } from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'
import { hasWorktreeRemovalRepoOwnerOnOtherHost } from '../../../workspaces/removal/worktree-removal-repo-owner'
import * as saved from '../../profile-save-domains'
import { notifyWorkspaceOwnershipGone } from '../../window-ownership-item-gone'
import { workspaceSessionPartitionIdsFor } from '../../restoring-sessions/session-owner-removal'
import { type WriteSchedulingOperations, scheduleSave } from '../profile-writing/write-scheduling'
import type { StoreRuntimeState } from '../store-runtime-state'
import {
  type SessionHostPartitionOperations,
  hasPersistedWorkspaceSession,
  partitionOwnsWorktreeTabs,
  removeWorkspaceSessionOwnersInPartition
} from '../workspace-sessions/session-host-partitions'
import {
  peekWorktreeMetaForHost,
  removeWorktreeMetadataForTargets
} from '../worktree-metadata/worktree-identity-metadata'

export type WorktreeMetadataRemovalTarget = {
  worktreeId: string
  hostId: ExecutionHostId | undefined
}

function readUnambiguousInstanceId(
  runtime: Pick<StoreRuntimeState, 'state'>,
  worktreeId: string,
  hostId: ExecutionHostId
): string | undefined {
  const alias = composeWorktreeHostIdentity(worktreeMetaHostFor(worktreeId, hostId), worktreeId)
  if ((runtime.state.worktreeIdentityAliases?.[alias]?.length ?? 0) > 1) {
    return undefined
  }
  return peekWorktreeMetaForHost(runtime, worktreeId, hostId)?.instanceId
}

export function removeWorktreeMetaRowsBatch(
  runtime: Pick<StoreRuntimeState, 'state'>,
  scheduling: WriteSchedulingOperations,
  sessions: SessionHostPartitionOperations,
  targets: readonly WorktreeMetadataRemovalTarget[]
): void {
  if (targets.length === 0) {
    return
  }
  const { state } = runtime
  const ownerKeysByPartition = new Map<WorkspaceSessionPartitionId, Set<string>>()
  const ownerPartitionKeysByPartition = new Map<WorkspaceSessionPartitionId, Set<string>>()
  const goneTargets = new Map<
    string,
    { hostId: ExecutionHostId; worktreeId: string; instanceId?: string }
  >()

  for (const { worktreeId, hostId } of targets) {
    const persistedOwner = state.worktreeMeta[worktreeId]?.hostId
    const owner = hostId ?? persistedOwner
    if (owner) {
      const goneKey = composeWorktreeHostIdentity(owner, worktreeId)
      if (!goneTargets.has(goneKey)) {
        goneTargets.set(goneKey, {
          hostId: owner,
          worktreeId,
          instanceId: readUnambiguousInstanceId(runtime, worktreeId, owner)
        })
      }
    }
    const preservesDifferentPersistedOwner = Boolean(
      hostId && persistedOwner && persistedOwner !== hostId
    )
    const ownerPartition = workspaceSessionOwnerPartitionForHost(owner)
    const preservesSameIdSessionOwner = Boolean(
      preservesDifferentPersistedOwner ||
      (owner &&
        hasWorktreeRemovalRepoOwnerOnOtherHost(
          { getRepos: () => state.repos },
          getRepoIdFromWorktreeId(worktreeId),
          ownerPartition
        ))
    )
    // Do not materialize partitions: that would fence sibling worktrees the host never persisted.
    for (const partition of workspaceSessionPartitionIdsFor(worktreeId, owner)) {
      if (
        !hasPersistedWorkspaceSession(sessions, partition) ||
        // Local can hold remote spill data; preserve it while another owner may use this ID.
        (preservesSameIdSessionOwner && partition !== ownerPartition)
      ) {
        continue
      }
      let keys = ownerKeysByPartition.get(partition)
      if (!keys) {
        keys = new Set()
        ownerKeysByPartition.set(partition, keys)
      }
      keys.add(worktreeId)
      if (partition === ownerPartition) {
        let ownerKeys = ownerPartitionKeysByPartition.get(partition)
        if (!ownerKeys) {
          ownerKeys = new Set()
          ownerPartitionKeysByPartition.set(partition, ownerKeys)
        }
        ownerKeys.add(worktreeId)
      }
    }
    if (!preservesDifferentPersistedOwner) {
      delete state.worktreeMeta[worktreeId]
      delete state.worktreeLineageById[worktreeId]
      delete state.workspaceLineageByChildKey[worktreeWorkspaceKey(worktreeId)]
      delete state.crossStoreLineageByChildKey?.[worktreeWorkspaceKey(worktreeId)]
    }
  }

  // Removing session owners can notify readers before the metadata save.
  invalidateWorktreeMetaStructureIndex(state.worktreeMeta)
  // Match legacy deletion scope; surviving hosts retain their identity rows.
  removeWorktreeMetadataForTargets(state, targets)

  for (const [partition, ownerKeys] of ownerKeysByPartition) {
    const ownerPartitionKeys = ownerPartitionKeysByPartition.get(partition)
    const survivingReposWithTabs = new Set<string>()
    if (ownerPartitionKeys && ownerPartitionKeys.size > 0) {
      const tabsByWorktree = sessions.getWorkspaceSession(partition).tabsByWorktree ?? {}
      for (const [id, tabs] of Object.entries(tabsByWorktree)) {
        if (!ownerKeys.has(id) && (tabs?.length ?? 0) > 0) {
          survivingReposWithTabs.add(getRepoIdFromWorktreeId(id))
        }
      }
    }
    // Fence only partitions with owned tabs; unrelated siblings must retain unsaved renderer state.
    const fencedKeys = new Set<string>()
    for (const worktreeId of ownerKeys) {
      if (
        partitionOwnsWorktreeTabs(sessions, worktreeId, partition) ||
        (ownerPartitionKeys?.has(worktreeId) &&
          !survivingReposWithTabs.has(getRepoIdFromWorktreeId(worktreeId)))
      ) {
        fencedKeys.add(worktreeId)
      }
    }
    removeWorkspaceSessionOwnersInPartition(sessions, ownerKeys, partition, {
      advanceTerminalTopologyRevision: (id) => fencedKeys.has(id)
    })
  }
  // Removal may release identity collisions that previously blocked metadata pruning for these repos.
  invalidateLocalWorktreeMetadataPruneInputsForOwners(
    targets.map((target) => target.worktreeId),
    'worktree-metadata-removed'
  )

  // Session partitions were already scheduled with scoped workspace sets above.
  scheduleSave(scheduling, saved.WORKTREE_METADATA_PRUNE_DOMAINS, undefined, undefined, {
    removedWorktreeMetaIds: new Set(targets.map((target) => target.worktreeId))
  })
  for (const target of goneTargets.values()) {
    notifyWorkspaceOwnershipGone(target.hostId, target.worktreeId, target.instanceId)
  }
}

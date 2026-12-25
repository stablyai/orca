import { invalidateWorktreeMetaStructureIndex } from '../worktree-metadata/worktree-meta-structure-index'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { workspaceSessionPartitionHostId as workspaceSessionOwnerPartitionForHost } from '../../../../shared/workspace-session/workspace-session-partition-owner'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { getWorktreeIdFromHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import { invalidateLocalWorktreeMetadataPruneInputsForOwners } from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'
import { hasWorktreeRemovalRepoOwnerOnOtherHost } from '../../../workspaces/removal/worktree-removal-repo-owner'
import * as saved from '../../profile-save-domains'
import {
  workspaceSessionPartitionIdsFor,
  type WorkspaceSessionOwnerRemovalOptions
} from '../../restoring-sessions/session-owner-removal'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import type { StoreRuntimeState } from '../store-runtime-state'
import {
  type SessionHostPartitionOperations,
  partitionOwnsWorktreeTabs
} from '../workspace-sessions/session-host-partitions'
import { removeWorktreeMetadataForTargets } from '../worktree-metadata/worktree-identity-metadata'

export type WorktreeMetadataRemovalTarget = {
  worktreeId: string
  hostId: ExecutionHostId | undefined
}

export function removeWorktreeMetaRowsBatch(
  runtime: Pick<StoreRuntimeState, 'state'>,
  scheduling: WriteSchedulingOperations,
  sessions: SessionHostPartitionOperations,
  targets: readonly WorktreeMetadataRemovalTarget[],
  options: Pick<WorkspaceSessionOwnerRemovalOptions, 'keepsUnsavedTexts'> = {}
): void {
  if (targets.length === 0) {
    return
  }
  const { state } = runtime
  const ownerKeysByPartition = new Map<WorkspaceSessionPartitionId, Set<string>>()
  const ownerPartitionKeysByPartition = new Map<WorkspaceSessionPartitionId, Set<string>>()

  for (const { worktreeId, hostId } of targets) {
    const persistedOwner = state.worktreeMeta[worktreeId]?.hostId
    const owner = hostId ?? persistedOwner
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
        !sessions.hasPersistedWorkspaceSession(partition) ||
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
    sessions.removeWorkspaceSessionOwnersInPartition(partition, ownerKeys, {
      ...options,
      advanceTerminalTopologyRevision: (id) => fencedKeys.has(id)
    })
  }
  // Removal may release identity collisions that previously blocked metadata pruning for these repos.
  invalidateLocalWorktreeMetadataPruneInputsForOwners(
    targets.map((target) => target.worktreeId),
    'worktree-metadata-removed'
  )

  // Session partitions were already scheduled with scoped workspace sets above.
  scheduling.scheduleSave(saved.WORKTREE_METADATA_PRUNE_DOMAINS, undefined, undefined, {
    removedWorktreeMetaIds: new Set(targets.map((target) => target.worktreeId))
  })
}

export type UnstampedOrphanMetaRemovalOptions = {
  preserveHostQualifiedAliases?: boolean
  onPreserved?: () => void
}

/** Remove only an unstamped bare legacy row; never retarget a stamped row or drop host-qualified aliases. */
export function removeUnhostedWorktreeMetaOperation(
  context: {
    runtime: Pick<StoreRuntimeState, 'state'>
    scheduling: WriteSchedulingOperations
    sessions: SessionHostPartitionOperations
  },
  worktreeId: string,
  options?: UnstampedOrphanMetaRemovalOptions
): boolean {
  const { runtime, scheduling, sessions } = context
  const { state } = runtime
  const bare = state.worktreeMeta[worktreeId]
  if (bare?.hostId) {
    options?.onPreserved?.()
    return false
  }
  if (options?.preserveHostQualifiedAliases) {
    const hasHostQualifiedAlias = Object.keys(state.worktreeIdentityAliases ?? {}).some(
      (alias) => getWorktreeIdFromHostIdentity(alias) === worktreeId
    )
    if (hasHostQualifiedAlias) {
      options.onPreserved?.()
      if (!Object.hasOwn(state.worktreeMeta, worktreeId)) {
        return false
      }
      delete state.worktreeMeta[worktreeId]
      invalidateWorktreeMetaStructureIndex(state.worktreeMeta)
      invalidateLocalWorktreeMetadataPruneInputsForOwners([worktreeId], 'worktree-metadata-removed')
      scheduling.scheduleSave(saved.WORKTREE_METADATA_PRUNE_DOMAINS, undefined, undefined, {
        removedWorktreeMetaIds: new Set([worktreeId])
      })
      return true
    }
  }
  removeWorktreeMetaRowsBatch(runtime, scheduling, sessions, [{ worktreeId, hostId: undefined }])
  return options?.preserveHostQualifiedAliases ? Boolean(bare) : true
}

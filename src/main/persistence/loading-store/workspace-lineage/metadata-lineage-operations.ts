import {
  hasWorktreeConversationLinks,
  getWorktreePushTargetAliases,
  type WorktreePushTargetRow
} from '../worktree-metadata/worktree-host-meta-projection'
import type { WorkspaceAttachmentMutation } from '../../../../shared/workspace-attachments/workspace-attachment-mutation'
import type { DiffCommentBaseMutation } from '../../../../shared/file-review/diff-comment-mutation'

import type { WorkspaceLineage, WorktreeLineage } from '../../../../shared/worktree/lineage-types'
import { toWorkspaceLineageRow } from '../../../../shared/worktree/lineage/worktree-lineage-workspace-row'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  composeWorktreeHostIdentity,
  type HostWorktreeTarget
} from '../../../../shared/worktree/host-qualified-identity'
import { worktreeMetaHostFor } from '../../../../shared/worktree/metadata/local-only-worktree-meta-ids'
import {
  type WorkspaceKey,
  folderWorkspaceKey,
  worktreeWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { StoreRuntimeState } from '../store-runtime-state'
import { type WriteSchedulingOperations, scheduleSave } from '../profile-writing/write-scheduling'
import type { SessionHostPartitionOperations } from '../workspace-sessions/session-host-partitions'
import { migrateWorktreeIdentity as migrateWorktreeIdentityOperation } from '../../tracking-repos/worktree-identity-migration'
import {
  getAllWorktreeMetaForHost as getAllWorktreeMetaForHostOperation,
  getWorktreeMetaForHost as getWorktreeMetaForHostOperation,
  listAllWorktreeMetaEntries as listAllWorktreeMetaEntriesOperation,
  migrateWorktreeMetadataLocator,
  peekWorktreeMetaForHost,
  setWorktreeMetaBatchForHost as setWorktreeMetaBatchForHostOperation,
  setWorktreeMetaForHost as setWorktreeMetaForHostOperation
} from '../worktree-metadata/worktree-identity-metadata'
import type { WorktreeMetaUpdateInput } from '../worktree-metadata/worktree-meta-write-normalization'
import * as saved from '../../profile-save-domains'
import { notifyWorkspaceOwnershipGone } from '../../window-ownership-item-gone'
import { releaseMatchingLineage } from './workspace-lineage-release'
import { keepsTextsOfMissingTargets } from '../../restoring-sessions/missing-workspace-unsaved-texts'
import { removeWorktreeMetaRowsBatch } from './worktree-metadata-removal'
import {
  pruneSessionlessMissingLocalWorktreeMetadataForRepo as pruneSessionlessMissingLocalWorktreeMetadataForRepoOperation,
  selectProbeableLocalWorktreeMetadataCandidates as selectProbeableLocalWorktreeMetadataCandidatesOperation
} from '../../tracking-repos/missing-local-worktree-metadata-pruning'
import {
  findDeletedStaleWorktreeMeta,
  removeStillStaleWorktreeMeta
} from '../../tracking-repos/stale-worktree-meta-gc'
import {
  captureNativeLocalWorktreeMetadataScanExpectation as captureNativeLocalWorktreeMetadataScanExpectationOperation,
  type LocalWorktreeMetadataPruneExpectation,
  type NativeLocalWorktreeMetadataScanExpectation
} from '../../tracking-repos/local-worktree-metadata-scan-expectation'

type MetadataLineageOperationsRuntime = Pick<StoreRuntimeState, 'state'>

const metadataLineageOperationsContext = Symbol('MetadataLineageOperations')
type MetadataLineageOperationsContext = {
  runtime: MetadataLineageOperationsRuntime
  scheduling: WriteSchedulingOperations
  sessions: SessionHostPartitionOperations
}

function saveDomains(owner: MetadataLineageOperations, domains: readonly string[]): void {
  scheduleSave(owner[metadataLineageOperationsContext].scheduling, domains)
}

export class MetadataLineageOperations {
  readonly [metadataLineageOperationsContext]: MetadataLineageOperationsContext

  constructor(
    runtime: MetadataLineageOperationsRuntime,
    scheduling: WriteSchedulingOperations,
    sessions: SessionHostPartitionOperations
  ) {
    this[metadataLineageOperationsContext] = { runtime, scheduling, sessions }
  }
  getWorktreeMeta(worktreeId: string): WorktreeMeta | undefined {
    return this[metadataLineageOperationsContext].runtime.state.worktreeMeta[worktreeId]
  }

  getWorktreeMetaForHost(
    worktreeId: string,
    executionHostId: ExecutionHostId
  ): WorktreeMeta | undefined {
    const { runtime, scheduling } = this[metadataLineageOperationsContext]
    return getWorktreeMetaForHostOperation(runtime, scheduling, worktreeId, executionHostId)
  }

  getAllWorktreeMeta(): Record<string, WorktreeMeta> {
    return this[metadataLineageOperationsContext].runtime.state.worktreeMeta
  }

  getAllWorktreeMetaForHost(
    hostId: ExecutionHostId,
    repoId?: string
  ): Record<string, WorktreeMeta> {
    return getAllWorktreeMetaForHostOperation(
      this[metadataLineageOperationsContext].runtime,
      hostId,
      repoId
    )
  }

  getWorktreePushTargetAliases(hostId: ExecutionHostId, repoId: string): WorktreePushTargetRow[] {
    return getWorktreePushTargetAliases(
      this[metadataLineageOperationsContext].runtime.state,
      hostId,
      repoId
    )
  }

  hasWorktreeConversationLinks(getHosts: () => ReadonlySet<ExecutionHostId>): boolean {
    return hasWorktreeConversationLinks(
      this[metadataLineageOperationsContext].runtime.state,
      getHosts
    )
  }

  listAllWorktreeMetaEntries() {
    return listAllWorktreeMetaEntriesOperation(this[metadataLineageOperationsContext].runtime)
  }

  captureNativeLocalWorktreeMetadataScanExpectation(
    repo: Repo
  ): NativeLocalWorktreeMetadataScanExpectation {
    return captureNativeLocalWorktreeMetadataScanExpectationOperation(
      this[metadataLineageOperationsContext].runtime.state,
      repo
    )
  }

  setWorktreeMeta(target: HostWorktreeTarget, meta: WorktreeMetaUpdateInput): WorktreeMeta {
    const { runtime, scheduling } = this[metadataLineageOperationsContext]
    return setWorktreeMetaForHostOperation(runtime, scheduling, target.id, target.hostId, meta)
  }

  setWorktreeMetaBatch(
    entries: readonly {
      target: HostWorktreeTarget
      meta: Partial<WorktreeMeta> & WorkspaceAttachmentMutation & DiffCommentBaseMutation
    }[]
  ): WorktreeMeta[] {
    return setWorktreeMetaBatchForHostOperation(
      this[metadataLineageOperationsContext].runtime,
      this[metadataLineageOperationsContext].scheduling,
      entries.map((entry) => ({
        worktreeId: entry.target.id,
        hostId: entry.target.hostId,
        meta: entry.meta
      }))
    )
  }

  removeWorktreeMeta(target: HostWorktreeTarget): void {
    const { runtime, scheduling, sessions } = this[metadataLineageOperationsContext]
    const alias = composeWorktreeHostIdentity(
      worktreeMetaHostFor(target.id, target.hostId),
      target.id
    )
    const instanceId =
      (runtime.state.worktreeIdentityAliases?.[alias]?.length ?? 0) > 1
        ? undefined
        : peekWorktreeMetaForHost(runtime, target.id, target.hostId)?.instanceId
    removeWorktreeMetaRowsBatch(runtime, scheduling, sessions, [
      { worktreeId: target.id, hostId: target.hostId }
    ])
    notifyWorkspaceOwnershipGone(target.hostId, target.id, instanceId)
  }

  /** A scan left these out: their unsaved texts stay unless the user removed the workspace. */
  removeWorktreeMetaBatch(targets: readonly HostWorktreeTarget[]): void {
    const { runtime, scheduling, sessions } = this[metadataLineageOperationsContext]
    const rows = targets.map(({ id, hostId }) => ({ worktreeId: id, hostId }))
    removeWorktreeMetaRowsBatch(runtime, scheduling, sessions, rows, {
      keepsUnsavedTexts: keepsTextsOfMissingTargets(runtime.state.repos, targets)
    })
  }

  removeUnhostedWorktreeMeta(worktreeId: string): boolean {
    const { runtime, scheduling, sessions } = this[metadataLineageOperationsContext]
    if (runtime.state.worktreeMeta[worktreeId]?.hostId) {
      return false
    }
    removeWorktreeMetaRowsBatch(runtime, scheduling, sessions, [{ worktreeId, hostId: undefined }])
    return true
  }

  selectProbeableLocalWorktreeMetadataCandidates(
    scan: NativeLocalWorktreeMetadataScanExpectation
  ): readonly LocalWorktreeMetadataPruneExpectation[] {
    return selectProbeableLocalWorktreeMetadataCandidatesOperation(
      this[metadataLineageOperationsContext].runtime.state,
      scan
    )
  }

  pruneSessionlessMissingLocalWorktreeMetadataForRepo(
    scan: NativeLocalWorktreeMetadataScanExpectation,
    missingMetadata: readonly LocalWorktreeMetadataPruneExpectation[]
  ): string[] {
    const removed = pruneSessionlessMissingLocalWorktreeMetadataForRepoOperation(
      this[metadataLineageOperationsContext].runtime.state,
      scan,
      missingMetadata
    )
    if (removed.length > 0) {
      scheduleSave(
        this[metadataLineageOperationsContext].scheduling,
        saved.WORKTREE_METADATA_PRUNE_DOMAINS,
        undefined,
        undefined,
        { removedWorktreeMetaIds: new Set(removed) }
      )
    }
    return removed
  }

  /** Stats each idle row's folder and volume, so callers run it after profile load and startup. */
  async gcStaleWorktreeMeta(): Promise<number> {
    const { runtime, scheduling } = this[metadataLineageOperationsContext]
    const now = Date.now()
    const deleted = await findDeletedStaleWorktreeMeta(runtime.state, now)
    const removed = removeStillStaleWorktreeMeta(runtime.state, deleted, now)
    if (removed.length > 0) {
      scheduleSave(scheduling, saved.WORKTREE_METADATA_PRUNE_DOMAINS, undefined, undefined, {
        removedWorktreeMetaIds: new Set(removed)
      })
    }
    return removed.length
  }

  getWorktreeLineage(worktreeId: string): WorktreeLineage | undefined {
    return this[metadataLineageOperationsContext].runtime.state.worktreeLineageById[worktreeId]
  }

  getAllWorktreeLineage(): Record<string, WorktreeLineage> {
    return this[metadataLineageOperationsContext].runtime.state.worktreeLineageById
  }

  /** Undefined when another host owns this raw-ID lineage bucket. */
  setWorktreeLineage(
    target: HostWorktreeTarget,
    lineage: WorktreeLineage
  ): WorktreeLineage | undefined {
    const state = this[metadataLineageOperationsContext].runtime.state
    if (!ownsRawIdBucket(state, target)) {
      return undefined
    }
    state.worktreeLineageById[target.id] = lineage
    // A child has at most one parent record; the workspace row mirrors this link.
    state.workspaceLineageByChildKey[worktreeWorkspaceKey(target.id)] =
      toWorkspaceLineageRow(lineage)
    delete state.crossStoreLineageByChildKey?.[worktreeWorkspaceKey(target.id)]
    saveDomains(this, saved.WORKSPACE_LINEAGE_DOMAINS)
    return lineage
  }

  removeWorktreeLineage(target: HostWorktreeTarget): void {
    const state = this[metadataLineageOperationsContext].runtime.state
    if (!ownsRawIdBucket(state, target)) {
      return
    }
    delete state.worktreeLineageById[target.id]
    delete state.workspaceLineageByChildKey[worktreeWorkspaceKey(target.id)]
    delete state.crossStoreLineageByChildKey?.[worktreeWorkspaceKey(target.id)]
    saveDomains(this, saved.WORKSPACE_LINEAGE_DOMAINS)
  }

  migrateWorktreeIdentity(target: HostWorktreeTarget, newWorktreeId: string, merge = false): void {
    const state = this[metadataLineageOperationsContext].runtime.state
    const legacyChanged =
      ownsRawIdBucket(state, target) &&
      migrateWorktreeIdentityOperation(state, target.id, newWorktreeId, merge)
    const canonicalChanged = migrateWorktreeMetadataLocator(
      state,
      target.id,
      newWorktreeId,
      target.hostId
    )
    if (legacyChanged || canonicalChanged) {
      // Legacy identity moves also touch sessions, lineage, mobile selections and UI state.
      saveDomains(
        this,
        legacyChanged ? saved.WORKTREE_IDENTITY_MIGRATION_DOMAINS : saved.WORKTREE_METADATA_DOMAINS
      )
    }
  }

  getWorkspaceLineage(childWorkspaceKey: WorkspaceKey): WorkspaceLineage | undefined {
    const { state } = this[metadataLineageOperationsContext].runtime
    return state.workspaceLineageByChildKey[childWorkspaceKey]
  }

  getAllWorkspaceLineage(): Record<WorkspaceKey, WorkspaceLineage> {
    return this[metadataLineageOperationsContext].runtime.state.workspaceLineageByChildKey
  }

  /** For a worktree parent whose worktree link couldn't be recorded; folder parents use
   * setFolderParentLineage, which keeps the child to one parent. */
  setWorkspaceLineage(lineage: WorkspaceLineage): WorkspaceLineage {
    const state = this[metadataLineageOperationsContext].runtime.state
    state.workspaceLineageByChildKey[lineage.childWorkspaceKey] = lineage
    delete state.crossStoreLineageByChildKey?.[lineage.childWorkspaceKey]
    saveDomains(this, ['workspaceLineageByChildKey', 'crossStoreLineageByChildKey'])
    return lineage
  }

  /** Drops the workspace links that match; returns the children it released. */
  removeWorkspaceLineage(matches: (lineage: WorkspaceLineage) => boolean): WorkspaceKey[] {
    const { runtime, scheduling } = this[metadataLineageOperationsContext]
    const links = runtime.state.workspaceLineageByChildKey
    return releaseMatchingLineage(links, Object.values(links), matches, () =>
      scheduleSave(scheduling, saved.WORKSPACE_LINEAGE_DOMAINS)
    )
  }
}

// The first host stamp owns raw-ID metadata and lineage buckets.
export function ownsRawIdBucket(
  state: MetadataLineageOperationsRuntime['state'],
  target: HostWorktreeTarget
): boolean {
  const owner = state.worktreeMeta[target.id]?.hostId
  return !owner || owner === target.hostId
}

export function removeWorkspaceLineageForRemovedFolder(
  owner: MetadataLineageOperations,
  folderWorkspaceId: string
): void {
  const folderKey = folderWorkspaceKey(folderWorkspaceId)
  // A cross-store record moves or drops with its child only.
  delete owner[metadataLineageOperationsContext].runtime.state.crossStoreLineageByChildKey?.[
    folderKey
  ]
  owner.removeWorkspaceLineage((lineage) => lineage.parentWorkspaceKey === folderKey)
}

import { validCrossStoreLineage } from '#shared/worktree/lineage/cross-store-lineage-records'
import * as records from './workspace-lineage-records'
import { assertPersistedLineageAcyclic } from '#shared/workspace-lineage-policy'
import {
  hasWorktreeConversationLinks,
  getWorktreePushTargetAliases,
  type WorktreePushTargetRow
} from '../worktree-metadata/worktree-host-meta-projection'
import type { WorkspaceAttachmentMutation } from '../../../../shared/workspace-attachments/workspace-attachment-mutation'
import type { DiffCommentBaseMutation } from '../../../../shared/file-review/diff-comment-mutation'

import type { WorkspaceLineage, WorktreeLineage } from '../../../../shared/worktree/lineage-types'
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
  folderWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import type { SessionHostPartitionOperations } from '../workspace-sessions/session-host-partitions'
import { migrateWorktreeIdentity as migrateWorktreeIdentityOperation } from '../../tracking-repos/worktree-identity-migration'
import {
  getAllWorktreeMetaForHost as getAllWorktreeMetaForHostOperation,
  getWorktreeMetaForHost as getWorktreeMetaForHostOperation,
  listAllWorktreeMetaEntries as listAllWorktreeMetaEntriesOperation,
  migrateWorktreeMetadataLocator,
  peekWorktreeMetaForHost as peekWorktreeMetaForHostOperation,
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

export class MetadataLineageOperations {
  constructor(
    private readonly runtime: MetadataLineageOperationsRuntime,
    private readonly scheduling: WriteSchedulingOperations,
    private readonly sessions: SessionHostPartitionOperations
  ) {}
  getWorktreeMeta(worktreeId: string): WorktreeMeta | undefined {
    return this.runtime.state.worktreeMeta[worktreeId]
  }

  getWorktreeMetaForHost(
    worktreeId: string,
    executionHostId: ExecutionHostId
  ): WorktreeMeta | undefined {
    const { runtime, scheduling } = this
    return getWorktreeMetaForHostOperation(runtime, scheduling, worktreeId, executionHostId)
  }

  /** Read-only: never migrates a legacy row or schedules a save. */
  peekWorktreeMetaForHost(
    worktreeId: string,
    executionHostId: ExecutionHostId
  ): WorktreeMeta | undefined {
    return peekWorktreeMetaForHostOperation(this.runtime, worktreeId, executionHostId)
  }

  getAllWorktreeMeta(): Record<string, WorktreeMeta> {
    return this.runtime.state.worktreeMeta
  }

  getAllWorktreeMetaForHost(
    hostId: ExecutionHostId,
    repoId?: string
  ): Record<string, WorktreeMeta> {
    return getAllWorktreeMetaForHostOperation(this.runtime, hostId, repoId)
  }

  getWorktreePushTargetAliases(hostId: ExecutionHostId, repoId: string): WorktreePushTargetRow[] {
    return getWorktreePushTargetAliases(this.runtime.state, hostId, repoId)
  }

  hasWorktreeConversationLinks(getHosts: () => ReadonlySet<ExecutionHostId>): boolean {
    return hasWorktreeConversationLinks(this.runtime.state, getHosts)
  }

  listAllWorktreeMetaEntries() {
    return listAllWorktreeMetaEntriesOperation(this.runtime)
  }

  captureNativeLocalWorktreeMetadataScanExpectation(
    repo: Repo
  ): NativeLocalWorktreeMetadataScanExpectation {
    return captureNativeLocalWorktreeMetadataScanExpectationOperation(this.runtime.state, repo)
  }

  setWorktreeMeta(target: HostWorktreeTarget, meta: WorktreeMetaUpdateInput): WorktreeMeta {
    const { runtime, scheduling } = this
    return setWorktreeMetaForHostOperation(runtime, scheduling, target.id, target.hostId, meta)
  }

  setWorktreeMetaBatch(
    entries: readonly {
      target: HostWorktreeTarget
      meta: Partial<WorktreeMeta> & WorkspaceAttachmentMutation & DiffCommentBaseMutation
    }[]
  ): WorktreeMeta[] {
    return setWorktreeMetaBatchForHostOperation(
      this.runtime,
      this.scheduling,
      entries.map((entry) => ({
        worktreeId: entry.target.id,
        hostId: entry.target.hostId,
        meta: entry.meta
      }))
    )
  }

  removeWorktreeMeta(target: HostWorktreeTarget): void {
    const { runtime, scheduling, sessions } = this
    const alias = composeWorktreeHostIdentity(
      worktreeMetaHostFor(target.id, target.hostId),
      target.id
    )
    const instanceId =
      (runtime.state.worktreeIdentityAliases?.[alias]?.length ?? 0) > 1
        ? undefined
        : peekWorktreeMetaForHostOperation(runtime, target.id, target.hostId)?.instanceId
    removeWorktreeMetaRowsBatch(runtime, scheduling, sessions, [
      { worktreeId: target.id, hostId: target.hostId }
    ])
    notifyWorkspaceOwnershipGone(target.hostId, target.id, instanceId)
  }

  /** A scan left these out: their unsaved texts stay unless the user removed the workspace. */
  removeWorktreeMetaBatch(targets: readonly HostWorktreeTarget[]): void {
    const { runtime, scheduling, sessions } = this
    const rows = targets.map(({ id, hostId }) => ({ worktreeId: id, hostId }))
    removeWorktreeMetaRowsBatch(runtime, scheduling, sessions, rows, {
      keepsUnsavedTexts: keepsTextsOfMissingTargets(runtime.state.repos, targets)
    })
  }

  removeUnhostedWorktreeMeta(worktreeId: string): boolean {
    const { runtime, scheduling, sessions } = this
    if (runtime.state.worktreeMeta[worktreeId]?.hostId) {
      return false
    }
    removeWorktreeMetaRowsBatch(runtime, scheduling, sessions, [{ worktreeId, hostId: undefined }])
    return true
  }

  selectProbeableLocalWorktreeMetadataCandidates(
    scan: NativeLocalWorktreeMetadataScanExpectation
  ): readonly LocalWorktreeMetadataPruneExpectation[] {
    return selectProbeableLocalWorktreeMetadataCandidatesOperation(this.runtime.state, scan)
  }

  pruneSessionlessMissingLocalWorktreeMetadataForRepo(
    scan: NativeLocalWorktreeMetadataScanExpectation,
    missingMetadata: readonly LocalWorktreeMetadataPruneExpectation[]
  ): string[] {
    const removed = pruneSessionlessMissingLocalWorktreeMetadataForRepoOperation(
      this.runtime.state,
      scan,
      missingMetadata
    )
    if (removed.length > 0) {
      this.scheduling.scheduleSave(saved.WORKTREE_METADATA_PRUNE_DOMAINS, undefined, undefined, {
        removedWorktreeMetaIds: new Set(removed)
      })
    }
    return removed
  }

  /** Stats each idle row's folder and volume, so callers run it after profile load and startup. */
  async gcStaleWorktreeMeta(): Promise<number> {
    const { runtime, scheduling } = this
    const now = Date.now()
    const deleted = await findDeletedStaleWorktreeMeta(runtime.state, now)
    const removed = removeStillStaleWorktreeMeta(runtime.state, deleted, now)
    if (removed.length > 0) {
      scheduling.scheduleSave(saved.WORKTREE_METADATA_PRUNE_DOMAINS, undefined, undefined, {
        removedWorktreeMetaIds: new Set(removed)
      })
    }
    return removed.length
  }

  getWorktreeLineage(worktreeId: string): WorktreeLineage | undefined {
    const { state } = this.runtime
    return records.projectWorktreeLineage(state, worktreeId)
  }

  getAllWorktreeLineage(): Record<string, WorktreeLineage> {
    return records.projectAllWorktreeLineage(this.runtime.state)
  }

  private readonly handovers = new records.WorkspaceHandovers()

  captureHandover(target: HostWorktreeTarget, instance: string, id: string) {
    return this.handovers.capture(this.runtime, target, instance, id, (botOwner) => {
      this.setWorktreeMeta(target, { botOwner })
      this.saveDomains(saved.WORKSPACE_LINEAGE_DOMAINS)
    })
  }

  restoreHandover(target: HostWorktreeTarget, id: string): boolean {
    return (
      ownsRawIdBucket(this.runtime.state, target) &&
      this.handovers.restore(this.runtime.state, target, id)
    )
  }

  savedLineageReader(options?: { skipMalformed: boolean }) {
    return records.savedLineageReader(this.runtime.state, options)
  }

  getLineageForPruning() {
    const state = this.runtime.state
    return {
      worktreeLineage: state.worktreeLineageById,
      workspaceLineage: state.workspaceLineageByChildKey,
      crossStoreLineage: validCrossStoreLineage(state.crossStoreLineageByChildKey)
    }
  }

  validatePersistedLineageParent(lineage: WorkspaceLineage, hostId: ExecutionHostId): void {
    const state = this.runtime.state
    assertPersistedLineageAcyclic(state, lineage, hostId)
  }

  /** Undefined when another host owns this raw-ID lineage bucket. */
  setWorktreeLineage(
    target: HostWorktreeTarget,
    lineage: WorktreeLineage
  ): WorktreeLineage | undefined {
    const state = this.runtime.state
    if (!ownsRawIdBucket(state, target) || !records.writeWorktreeParent(state, target, lineage)) {
      return undefined
    }
    this.saveDomains(saved.WORKSPACE_LINEAGE_DOMAINS)
    return lineage
  }

  removeWorktreeLineage(target: HostWorktreeTarget): void {
    const state = this.runtime.state
    if (!ownsRawIdBucket(state, target)) {
      return
    }
    records.clearWorktreeParent(state, target.id)
    this.saveDomains(saved.WORKSPACE_LINEAGE_DOMAINS)
  }

  migrateWorktreeIdentity(target: HostWorktreeTarget, newWorktreeId: string, merge = false): void {
    const state = this.runtime.state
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
      this.saveDomains(
        legacyChanged ? saved.WORKTREE_IDENTITY_MIGRATION_DOMAINS : saved.WORKTREE_METADATA_DOMAINS
      )
    }
  }

  getWorkspaceLineage(childWorkspaceKey: WorkspaceKey): WorkspaceLineage | undefined {
    const { state } = this.runtime
    return records.projectWorkspaceLineage(state, childWorkspaceKey)
  }

  getAllWorkspaceLineage(): Record<WorkspaceKey, WorkspaceLineage> {
    return records.projectAllWorkspaceLineage(this.runtime.state)
  }

  /** For a worktree parent whose worktree link couldn't be recorded; folder parents use
   * setFolderParentLineage, which keeps the child to one parent. */
  setWorkspaceLineage(lineage: WorkspaceLineage): WorkspaceLineage | undefined {
    const state = this.runtime.state
    if (!records.writeWorkspaceParent(state, lineage)) {
      return undefined
    }
    this.saveDomains(['workspaceLineageByChildKey', 'crossStoreLineageByChildKey'])
    return lineage
  }

  /** Drops the workspace links that match; returns the children it released. */
  removeWorkspaceLineage(matches: (lineage: WorkspaceLineage) => boolean): WorkspaceKey[] {
    const { runtime, scheduling } = this
    const links = runtime.state.workspaceLineageByChildKey
    return releaseMatchingLineage(links, Object.values(links), matches, () =>
      scheduling.scheduleSave(saved.WORKSPACE_LINEAGE_DOMAINS)
    )
  }

  private saveDomains(domains: readonly string[]): void {
    this.scheduling.scheduleSave(domains)
  }

  removeWorkspaceLineageForRemovedFolder(folderWorkspaceId: string): void {
    const folderKey = folderWorkspaceKey(folderWorkspaceId)
    // A cross-store record moves or drops with its child only.
    delete this.runtime.state.crossStoreLineageByChildKey?.[folderKey]
    this.removeWorkspaceLineage((lineage) => lineage.parentWorkspaceKey === folderKey)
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

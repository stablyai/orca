import { randomUUID } from 'node:crypto'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { PrimaryStateWriteOperations } from './primary-state-writes'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  notifyWorkspaceSessionWritten,
  type WrittenWorkspaceScope,
  type WorkspaceSessionOperationListener,
  type WorkspaceSessionWriteListener
} from '../workspace-sessions/workspace-session-write-listeners'
import type { PartitionHeldLayout } from '../workspace-sessions/held-layouts'
import { retireClaimedHistoryLinks } from '../worktree-metadata/retire-claimed-history-links'
import {
  savedWorkspaceRoutingCatalog,
  WORKTREE_METADATA_DOMAINS,
  savesUserChange,
  type ProfileSaveDomains
} from '../../profile-save-domains'
import { isWorkspaceSessionDomain } from '../../workspace-session-domains'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import {
  invalidateLocalTaskFolderRootsIndex,
  invalidateWorktreeIdentityAliasesIndex,
  invalidateWorktreeMetaStructureIndex
} from '../worktree-metadata/worktree-meta-structure-index'

export type StateWriteOptions = {
  /** Set only when the write leaves every host's and folder's external conversation links unchanged. */
  preservesExternalConversationLinks?: boolean
  /** Set when only this single workspace's external conversation links could have changed. */
  externalConversationLinksUpdate?: {
    workspace: { worktreeId: string; sshHostId: ExecutionHostId | null }
    externalConversations: unknown
  }
  /** A folder write changed only its links and write timestamp. */
  onlyExternalConversationLinks?: true
  /** Set only when the write leaves every workspace's unread and archived flags unchanged. */
  preservesUnreadState?: boolean
  /** Set only when the write neither added nor removed any key in `state.worktreeMeta`. */
  preservesWorktreeMetaKeys?: boolean
  preservesTaskFolderRoots?: boolean
  /** Set only when every mutated worktree metadata row is reported through `onWorktreeMetaWritten`. */
  notifiesWorktreeMetaListeners?: boolean
  /** Set only when a worktree metadata write leaves every workspace's title fields (`displayName`, host identity) unchanged. */
  preservesWindowTitleFields?: boolean
  /** Exact worktree IDs deleted from `worktreeMeta`, so listeners can invalidate only those rows instead of every workspace. */
  removedWorktreeMetaIds?: ReadonlySet<string>
  /** Set only when a catalog write cannot re-home any surviving workspace's session partition. */
  preservesRoutingCatalog?: boolean
  /** Set when no field a person chooses changed, so the save keeps its usual delay. */
  background?: boolean
}

type UnreadFlags = { isUnread?: boolean; isArchived?: boolean }

/** Marks a one-record write that kept its unread and archived flags; a missing record had neither. */
export function withUnreadStateHint(
  options: StateWriteOptions | undefined,
  previous: UnreadFlags | undefined,
  next: UnreadFlags
): StateWriteOptions | undefined {
  return Boolean(previous?.isUnread) === Boolean(next.isUnread) &&
    Boolean(previous?.isArchived) === Boolean(next.isArchived)
    ? { ...options, preservesUnreadState: true }
    : options
}

export function workspaceLinkWriteOptions(
  workspace: { worktreeId: string; sshHostId: ExecutionHostId | null },
  changedExternalConversations: boolean,
  externalConversations: unknown,
  orderPreserved = true
): StateWriteOptions | undefined {
  if (!orderPreserved) {
    return undefined
  }
  return changedExternalConversations
    ? { externalConversationLinksUpdate: { workspace, externalConversations } }
    : { preservesExternalConversationLinks: true }
}

/** Undefined means any domain may have changed. */
export type StateWriteListener = (
  dirtyDomains: readonly string[] | undefined,
  options?: StateWriteOptions
) => void
/** One host's worktree metadata row before and after a write. */
export type WorktreeMetaWriteListener = (write: {
  worktreeId: string
  hostId: ExecutionHostId
  previous: WorktreeMeta | undefined
  next: WorktreeMeta
}) => void

const SAVE_DEBOUNCE_MS = 1_000
const SAVE_MAX_WAIT_MS = 5_000

type WriteSchedulingOperationsRuntime = Pick<
  StoreRuntimeState,
  | 'activeViewPreference'
  | 'admission'
  | 'automationList'
  | 'automationRunsChanges'
  | 'changes'
  | 'heldLayouts'
  | 'listeners'
  | 'pendingWork'
  | 'ptyBindingGenerations'
  | 'saveTimer'
  | 'state'
>

export class WriteSchedulingOperations {
  /** This store's workspaceMetadata position: a new epoch per process, one seq per published record. */
  private readonly metadataEpoch = randomUUID()
  private metadataSeq = 0

  constructor(
    private readonly runtime: WriteSchedulingOperationsRuntime,
    private readonly writes: PrimaryStateWriteOperations
  ) {}

  async waitForPendingWrite(): Promise<void> {
    const { runtime } = this
    await Promise.all([
      runtime.pendingWork.write,
      runtime.activeViewPreference.waitForPendingWrite()
    ])
  }

  /** Observe in-memory session writes; callbacks must not throw or block. */
  onWorkspaceSessionWritten(listener: WorkspaceSessionWriteListener): () => void {
    return this.runtime.listeners.onSessionWritten(listener)
  }

  /** Main-owned layouts notify once after all declared partitions; callbacks must not throw or block. */
  onWorkspaceSessionOperationEnded(listener: WorkspaceSessionOperationListener): () => void {
    return this.runtime.listeners.onSessionOperationEnded(listener)
  }

  getPtyBindingGeneration(hostId: WorkspaceSessionPartitionId, leafId: string): number | undefined {
    return this.runtime.ptyBindingGenerations.of(hostId, leafId)
  }

  getPtyBindingGenerations(
    hostId: WorkspaceSessionPartitionId
  ): ReadonlyMap<string, number> | undefined {
    return this.runtime.ptyBindingGenerations.forHost(hostId)
  }

  getPtyBindingGenerationVersion(hostId?: WorkspaceSessionPartitionId): number {
    return this.runtime.ptyBindingGenerations.version(hostId)
  }

  getHeldLayouts(hostId: WorkspaceSessionPartitionId): PartitionHeldLayout | undefined {
    return this.runtime.heldLayouts.get(hostId)
  }

  /** Observe save-scheduling writes; callbacks must not throw or block. */
  onStateWritten(listener: StateWriteListener): () => void {
    return this.runtime.listeners.onStateWritten(listener)
  }

  /** The workspaceMetadata position a listing records when it reads metadata. */
  getWorkspaceMetadataCursor(): { epoch: string; seq: number } {
    return { epoch: this.metadataEpoch, seq: this.metadataSeq }
  }

  /** Advances the position for one published record; call in the same turn as its metadata write. */
  advanceWorkspaceMetadataCursor(): { epoch: string; seq: number } {
    this.metadataSeq += 1
    return this.getWorkspaceMetadataCursor()
  }

  /** Observe each host-qualified worktree metadata write; callbacks must not throw, block or write. */
  onWorktreeMetaWritten(listener: WorktreeMetaWriteListener): () => void {
    return this.runtime.listeners.onWorktreeMetaWritten(listener)
  }

  /** For a store whose process can end while its windows stay open: they would show what it lost. */
  saveUserChangesAtOnce(): void {
    this.writes.savesUserChangesAtOnce = true
  }

  /** Saves the rows of the domains a mutation changed; `written` names the partition's changed workspaces when the writer knows them. */
  scheduleSave(
    domains: ProfileSaveDomains,
    writtenHostId?: WorkspaceSessionPartitionId,
    written?: WrittenWorkspaceScope,
    options?: StateWriteOptions
  ): void {
    this.scheduleDomainSave(domains, writtenHostId, written, options)
  }

  /** Startup load, migration and maintenance resume only: their changes span the profile. */
  scheduleFullSave(): void {
    this.scheduleDomainSave(undefined)
  }

  private scheduleDomainSave(
    dirtyDomains: readonly string[] | undefined,
    writtenHostId?: WorkspaceSessionPartitionId,
    written?: WrittenWorkspaceScope,
    options?: StateWriteOptions
  ): void {
    const { runtime, writes } = this
    const { admission, automationRunsChanges, changes, saveTimer } = runtime
    if (dirtyDomains === undefined || dirtyDomains.includes('worktreeMeta')) {
      if (!options?.preservesWorktreeMetaKeys) {
        invalidateWorktreeMetaStructureIndex(runtime.state.worktreeMeta)
      } else if (!options?.preservesTaskFolderRoots) {
        invalidateLocalTaskFolderRootsIndex(runtime.state.worktreeMeta)
      }
    }
    if (dirtyDomains === undefined || dirtyDomains.includes('worktreeIdentityAliases')) {
      invalidateWorktreeIdentityAliasesIndex(runtime.state.worktreeIdentityAliases)
    }
    const rootsChanged =
      savedWorkspaceRoutingCatalog(dirtyDomains, options) ||
      (dirtyDomains?.includes('worktreeMeta') && !options?.preservesTaskFolderRoots)
    if (rootsChanged && retireClaimedHistoryLinks(runtime.state) && dirtyDomains) {
      dirtyDomains = [...new Set([...dirtyDomains, ...WORKTREE_METADATA_DOMAINS])]
    }
    notifyWorkspaceSessionWritten(
      runtime,
      dirtyDomains,
      writtenHostId,
      written?.workspaces,
      written?.refs
    )
    runtime.listeners.stateWritten(dirtyDomains, options)
    if (
      dirtyDomains === undefined ||
      dirtyDomains.length === 0 ||
      !dirtyDomains.every(isWorkspaceSessionDomain)
    ) {
      runtime.automationList.forget()
    }
    // A run list replaced outside the run-patch path saves as a whole row; older pending patches are stale.
    if (
      (dirtyDomains === undefined || dirtyDomains.includes('automationRuns')) &&
      !automationRunsChanges.isTracking(runtime.state.automationRuns)
    ) {
      automationRunsChanges.markReplace()
    }
    if (dirtyDomains === undefined) {
      changes.markEverything()
    } else {
      changes.markDomains(...dirtyDomains)
    }
    // A timer admitted after the final snapshot could outlive the awaited shutdown work.
    if (admission.isFinalizing) {
      return
    }
    changes.recordEditTo(dirtyDomains)
    if (admission.writesFrozen) {
      return
    }
    if (writes.maySaveAtOnce && savesUserChange(dirtyDomains, options)) {
      saveTimer.settle()
      writes.flushScheduled()
      return
    }
    // Keep an already-armed shorter layout write-behind timer rather than pushing it out to 1 s.
    if (saveTimer.isLayoutSaveArmed) {
      return
    }
    saveTimer.debounce('default', { quietMs: SAVE_DEBOUNCE_MS, maxWaitMs: SAVE_MAX_WAIT_MS }, () =>
      writes.flushScheduled()
    )
  }
}

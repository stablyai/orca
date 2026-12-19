import type { StoreRuntimeState } from '../store-runtime-state'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { PrimaryStateWriteOperations } from './primary-state-writes'
import { flushScheduledWrite } from './primary-state-writes'
import { markNonLayoutSessionWrite } from './primary-state-write-runtime'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import {
  notifyWorkspaceSessionWritten,
  type WrittenWorkspaceScope,
  type WorkspaceSessionOperationListener,
  type WorkspaceSessionWriteListener
} from '../workspace-sessions/workspace-session-write-listeners'
import {
  ptyBindingGenerationOf,
  ptyBindingGenerationsForHost,
  ptyBindingGenerationVersion
} from '../terminal-bindings/pty-binding-generations'
import type { PartitionHeldLayout } from '../workspace-sessions/held-layouts'
import type { ProfileSaveDomains } from '../../profile-save-domains'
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
  | 'automationListProjectionCache'
  | 'automationRunsChanges'
  | 'dirtyProfileStateDomains'
  | 'firstPendingSaveAt'
  | 'pendingWrite'
  | 'profileMaintenancePending'
  | 'quitFlushStarted'
  | 'writeGeneration'
  | 'lastDurableWriteGeneration'
  | 'lastNonLayoutSessionWriteGeneration'
  | 'writeTimer'
  | 'writeTimerKind'
  | 'writesFrozen'
  | 'workspaceSessionWriteListeners'
  | 'workspaceSessionOperationListeners'
  | 'stateWriteListeners'
  | 'durableWriteListeners'
  | 'worktreeMetaWriteListeners'
  | 'workspaceMetadataCursor'
  | 'ptyBindingGenerations'
  | 'heldLayouts'
  | 'state'
>

const writeSchedulingOperationsContext = Symbol('WriteSchedulingOperations')
type WriteSchedulingOperationsContext = {
  runtime: WriteSchedulingOperationsRuntime
  writes: PrimaryStateWriteOperations
}

export class WriteSchedulingOperations {
  readonly [writeSchedulingOperationsContext]: WriteSchedulingOperationsContext

  constructor(runtime: WriteSchedulingOperationsRuntime, writes: PrimaryStateWriteOperations) {
    this[writeSchedulingOperationsContext] = { runtime, writes }
  }

  async waitForPendingWrite(): Promise<void> {
    const { runtime } = this[writeSchedulingOperationsContext]
    await Promise.all([runtime.pendingWrite, runtime.activeViewPreference.waitForPendingWrite()])
  }

  /** Observe in-memory session writes; callbacks must not throw or block. */
  onWorkspaceSessionWritten(listener: WorkspaceSessionWriteListener): () => void {
    const { runtime } = this[writeSchedulingOperationsContext]
    runtime.workspaceSessionWriteListeners.add(listener)
    return () => {
      runtime.workspaceSessionWriteListeners.delete(listener)
    }
  }

  /** Main-owned layouts notify once after all declared partitions; callbacks must not throw or block. */
  onWorkspaceSessionOperationEnded(listener: WorkspaceSessionOperationListener): () => void {
    const { runtime } = this[writeSchedulingOperationsContext]
    runtime.workspaceSessionOperationListeners.add(listener)
    return () => {
      runtime.workspaceSessionOperationListeners.delete(listener)
    }
  }

  getPtyBindingGeneration(hostId: WorkspaceSessionPartitionId, leafId: string): number | undefined {
    return ptyBindingGenerationOf(this[writeSchedulingOperationsContext].runtime, hostId, leafId)
  }

  getPtyBindingGenerations(
    hostId: WorkspaceSessionPartitionId
  ): ReadonlyMap<string, number> | undefined {
    return ptyBindingGenerationsForHost(this[writeSchedulingOperationsContext].runtime, hostId)
  }

  getPtyBindingGenerationVersion(hostId?: WorkspaceSessionPartitionId): number {
    return ptyBindingGenerationVersion(this[writeSchedulingOperationsContext].runtime, hostId)
  }

  getHeldLayouts(hostId: WorkspaceSessionPartitionId): PartitionHeldLayout | undefined {
    return this[writeSchedulingOperationsContext].runtime.heldLayouts.get(hostId)
  }

  /** Observe save-scheduling writes; callbacks must not throw or block. */
  onStateWritten(listener: StateWriteListener): () => void {
    const { runtime } = this[writeSchedulingOperationsContext]
    runtime.stateWriteListeners.add(listener)
    return () => {
      runtime.stateWriteListeners.delete(listener)
    }
  }

  onDurableWrite(listener: (generation: number) => void): () => void {
    const { runtime } = this[writeSchedulingOperationsContext]
    runtime.durableWriteListeners.add(listener)
    return () => {
      runtime.durableWriteListeners.delete(listener)
    }
  }

  getWriteGeneration(): number {
    return this[writeSchedulingOperationsContext].runtime.writeGeneration
  }

  getDurableWriteGeneration(): number {
    return this[writeSchedulingOperationsContext].runtime.lastDurableWriteGeneration
  }

  /** The workspaceMetadata position a listing records when it reads metadata. */
  getWorkspaceMetadataCursor(): { epoch: string; seq: number } {
    const { epoch, seq } = this[writeSchedulingOperationsContext].runtime.workspaceMetadataCursor
    return { epoch, seq }
  }

  /** Advances the position for one published record; call in the same turn as its metadata write. */
  advanceWorkspaceMetadataCursor(): { epoch: string; seq: number } {
    const cursor = this[writeSchedulingOperationsContext].runtime.workspaceMetadataCursor
    cursor.seq += 1
    return { epoch: cursor.epoch, seq: cursor.seq }
  }

  /** Observe each host-qualified worktree metadata write; callbacks must not throw, block or write. */
  onWorktreeMetaWritten(listener: WorktreeMetaWriteListener): () => void {
    const { runtime } = this[writeSchedulingOperationsContext]
    runtime.worktreeMetaWriteListeners.add(listener)
    return () => {
      runtime.worktreeMetaWriteListeners.delete(listener)
    }
  }
}

/** Saves the rows of the domains a mutation changed; `written` names the partition's changed workspaces when the writer knows them. */
export function scheduleSave(
  owner: WriteSchedulingOperations,
  domains: ProfileSaveDomains,
  writtenHostId?: WorkspaceSessionPartitionId,
  written?: WrittenWorkspaceScope,
  options?: StateWriteOptions
): void {
  scheduleDomainSave(owner, domains, writtenHostId, written, options)
}

/** Startup load, migration and maintenance resume only: their changes span the profile. */
export function scheduleFullProfileSave(owner: WriteSchedulingOperations): void {
  scheduleDomainSave(owner, undefined)
}

function scheduleDomainSave(
  owner: WriteSchedulingOperations,
  dirtyDomains: readonly string[] | undefined,
  writtenHostId?: WorkspaceSessionPartitionId,
  written?: WrittenWorkspaceScope,
  options?: StateWriteOptions
): void {
  const { runtime, writes } = owner[writeSchedulingOperationsContext]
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
  notifyWorkspaceSessionWritten(
    runtime,
    dirtyDomains,
    writtenHostId,
    written?.workspaces,
    written?.refs
  )
  for (const listener of runtime.stateWriteListeners) {
    try {
      listener(dirtyDomains, options)
    } catch (error) {
      // The state already changed; one observer's failure must not hide it from the rest or skip its save.
      console.error('[store] state write listener failed:', error)
    }
  }
  runtime.automationListProjectionCache = null
  // A run list replaced outside the run-patch path saves as a whole row; older pending patches are stale.
  if (
    (dirtyDomains === undefined || dirtyDomains.includes('automationRuns')) &&
    !runtime.automationRunsChanges.isTracking(runtime.state.automationRuns)
  ) {
    runtime.automationRunsChanges.markReplace()
  }
  const trackedDomains = runtime.dirtyProfileStateDomains
  if (dirtyDomains === undefined) {
    runtime.dirtyProfileStateDomains = null
  } else if (trackedDomains !== null) {
    for (const domain of dirtyDomains) {
      trackedDomains.add(domain)
    }
  }
  // A timer admitted after the final snapshot could outlive the awaited shutdown work.
  if (runtime.quitFlushStarted || runtime.profileMaintenancePending) {
    return
  }
  runtime.writeGeneration += 1
  markNonLayoutSessionWrite(runtime, dirtyDomains)
  if (runtime.writesFrozen) {
    return
  }
  // Keep an already-armed shorter layout write-behind timer rather than pushing it out to 1 s.
  if (runtime.writeTimer && runtime.writeTimerKind === 'layout') {
    return
  }
  const now = Date.now()
  runtime.firstPendingSaveAt ??= now
  if (runtime.writeTimer) {
    clearTimeout(runtime.writeTimer)
  }
  const untilMaxWait = Math.max(0, runtime.firstPendingSaveAt + SAVE_MAX_WAIT_MS - now)
  const delay = Math.min(SAVE_DEBOUNCE_MS, untilMaxWait)
  runtime.writeTimerKind = 'default'
  runtime.writeTimer = setTimeout(() => {
    runtime.writeTimer = null
    runtime.writeTimerKind = null
    runtime.firstPendingSaveAt = null
    flushScheduledWrite(writes)
  }, delay)
}

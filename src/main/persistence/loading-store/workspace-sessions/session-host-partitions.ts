import { notifyWorkspaceOwnershipGone } from '../../window-ownership-item-gone'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { HostWorktreeTarget } from '../../../../shared/worktree/host-qualified-identity'
import { getDefaultWorkspaceSession } from '../../../../shared/orca-profiles/constants'
import {
  readTerminalScrollbackSnapshot,
  statTerminalScrollbackSnapshotSize
} from '../../../pty/scrollback/terminal-scrollback-snapshot-nonblocking-reads'
import { findWorktreeIdForTab } from '../../restoring-sessions/pane-identity-migration'
import { invalidateLocalWorktreeMetadataPruneInputs } from '../../../workspaces/catalog/local-worktree-metadata-prune-gate'
import {
  removeWorkspaceSessionOwners,
  type WorkspaceSessionOwnerRemovalOptions
} from '../../restoring-sessions/session-owner-removal'
import type { StoreRuntimeState } from '../store-runtime-state'
import { storePartitionSession } from './teammate-tab-list-stamp'
import { forgetHeldLayouts, forgetHeldWorktrees } from './held-layouts'
import {
  filterRemovablePartitionOwners,
  groupTargetsBySessionPartition,
  normalizeHostWorkspaceSessionWrite,
  noteRuntimeTopologyChangesForOwners
} from './session-host-partition-removal'
import { WORKSPACE_SESSION_DOMAINS } from '../../workspace-session-domains'
import {
  pruneMissingLocalWorktreeSessionsForRepo as pruneMissingLocalWorktreeSessions,
  selectLocalWorktreeSessionOwnersForRepo,
  selectRemovableLocalWorktreeSessionOwners
} from '../../tracking-repos/missing-local-worktree-session-pruning'
import type { NativeLocalWorktreeMetadataScanExpectation } from '../../tracking-repos/local-worktree-metadata-scan-expectation'
import { type WriteSchedulingOperations, scheduleSave } from '../profile-writing/write-scheduling'
import type { WrittenWorkspaceScope } from './workspace-session-write-listeners'
import type { TerminalBindingRecoveryOperations } from '../terminal-bindings/terminal-binding-recovery'
import {
  isExecutionHostPartition,
  savedSessionPartitionIds,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { cachedSessionRefsForSession } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-ties'
import { noteSlicedSessionPatch } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { resolveHostId } from './session-host-partition-reads'

export {
  partitionHasOtherRepoWorktreeTabs,
  partitionOwnsWorktreeTabs,
  resolveHostId,
  withRequiredWorkspaceSessionMaps
} from './session-host-partition-reads'

type SessionHostPartitionOperationsRuntime = Pick<
  StoreRuntimeState,
  'state' | 'terminalScrollbackSnapshotStorage' | 'heldLayouts'
>

const sessionHostPartitionOperationsContext = Symbol('SessionHostPartitionOperations')
type SessionHostPartitionOperationsContext = {
  runtime: SessionHostPartitionOperationsRuntime
  scheduling: WriteSchedulingOperations
  bindingRecovery: TerminalBindingRecoveryOperations
}

export class SessionHostPartitionOperations {
  readonly [sessionHostPartitionOperationsContext]: SessionHostPartitionOperationsContext

  constructor(
    runtime: SessionHostPartitionOperationsRuntime,
    scheduling: WriteSchedulingOperations,
    bindingRecovery: TerminalBindingRecoveryOperations
  ) {
    this[sessionHostPartitionOperationsContext] = {
      runtime,
      scheduling,
      bindingRecovery
    }
  }

  getWorkspaceSession(hostId?: string | null): PersistedState['workspaceSession'] {
    const resolved = resolveHostId(hostId)
    const { state } = this[sessionHostPartitionOperationsContext].runtime
    return (
      (resolved === LOCAL_EXECUTION_HOST_ID
        ? state.workspaceSession
        : state.workspaceSessionsByHostId?.[resolved]) ?? getDefaultWorkspaceSession()
    )
  }

  /** Whether a partition is saved for this host (local always is), without listing them all. */
  hasWorkspaceSessionHost(hostId?: string | null): boolean {
    return hasPersistedWorkspaceSession(this, resolveHostId(hostId))
  }

  /** The machines with a saved partition, to enumerate hosts; the teammates' partition is none. */
  getWorkspaceSessionHostIds(): ExecutionHostId[] {
    return this.getAllWorkspaceSessionPartitionIds().filter(isExecutionHostPartition)
  }

  /** Every saved partition, for persistence, topology, hydration and removal. */
  getAllWorkspaceSessionPartitionIds(): WorkspaceSessionPartitionId[] {
    const { state } = this[sessionHostPartitionOperationsContext].runtime
    return savedSessionPartitionIds(state.workspaceSessionsByHostId)
  }

  handBackDowngradedRuntimeSession(hostId: ExecutionHostId, session: WorkspaceSessionState): void {
    if (hostId !== LOCAL_EXECUTION_HOST_ID) {
      setHostWorkspaceSession(this, hostId, { ...this.getWorkspaceSession(hostId), ...session })
    }
  }

  removeWorkspaceSessionHost(hostId: ExecutionHostId): void {
    const runtime = this[sessionHostPartitionOperationsContext].runtime
    const partitions = runtime.state.workspaceSessionsByHostId
    if (hostId === LOCAL_EXECUTION_HOST_ID || partitions?.[hostId] === undefined) {
      return
    }
    const { [hostId]: _removed, ...remaining } = partitions
    runtime.state.workspaceSessionsByHostId = remaining
    forgetHeldLayouts(runtime, (heldHostId) => heldHostId === hostId)
    invalidateLocalWorktreeMetadataPruneInputs('session-host-removed')
    scheduleSave(
      this[sessionHostPartitionOperationsContext].scheduling,
      ['workspaceSessionsByHostId'],
      hostId
    )
  }

  readTerminalScrollbackSnapshotAsync(ref: string): Promise<string | null> {
    const storage =
      this[sessionHostPartitionOperationsContext].runtime.terminalScrollbackSnapshotStorage
    return readTerminalScrollbackSnapshot(ref, storage)
  }

  statTerminalScrollbackSnapshotSize(ref: string): Promise<number | null> {
    const storage =
      this[sessionHostPartitionOperationsContext].runtime.terminalScrollbackSnapshotStorage
    return statTerminalScrollbackSnapshotSize(ref, storage)
  }

  getWorktreeIdForTab(tabId: string): string | undefined {
    return findWorktreeIdForTab(this.getWorkspaceSession(), tabId)
  }

  removeWorkspaceSessionStateForWorktree(
    target: HostWorktreeTarget,
    options: { advanceTerminalTopologyRevision?: boolean } = {}
  ): void {
    this.removeWorkspaceSessionStateForWorktrees([target], options)
  }

  removeWorkspaceSessionStateForWorktrees(
    targets: readonly HostWorktreeTarget[],
    options: { advanceTerminalTopologyRevision?: boolean } = {}
  ): void {
    if (targets.length === 0) {
      return
    }
    for (const [resolved, ownerKeys] of groupTargetsBySessionPartition(targets)) {
      removeWorkspaceSessionOwnersInPartition(this, ownerKeys, resolved, options)
    }
    for (const target of targets) {
      notifyWorkspaceOwnershipGone(target.hostId, target.id)
    }
  }

  /** Candidates for the post-scan cleanup, filtered before any path probe. */
  selectRemovableLocalWorktreeSessionOwnersForRepo(repoId: string): string[] {
    const { state } = this[sessionHostPartitionOperationsContext].runtime
    return selectRemovableLocalWorktreeSessionOwners(
      state,
      repoId,
      selectLocalWorktreeSessionOwnersForRepo(state.workspaceSession, repoId)
    )
  }

  /** Drops local saved session state of worktrees a scan no longer lists and whose folders are gone. */
  pruneMissingLocalWorktreeSessionsForRepo(
    scan: NativeLocalWorktreeMetadataScanExpectation,
    missingWorktreeIds: readonly string[]
  ): string[] {
    const context = this[sessionHostPartitionOperationsContext]
    const before = ORCA_LAYOUT_OWNER_IS_MAIN ? context.runtime.state.workspaceSession : undefined
    const removed = pruneMissingLocalWorktreeSessions(
      context.runtime.state,
      scan,
      missingWorktreeIds
    )
    if (removed.length > 0) {
      forgetHeldWorktrees(context.runtime, LOCAL_EXECUTION_HOST_ID, removed)
      // Releasing session ownership unblocks metadata pruning for the same worktrees.
      invalidateLocalWorktreeMetadataPruneInputs('missing-worktree-sessions-pruned')
      let writtenScope: WrittenWorkspaceScope | undefined
      if (ORCA_LAYOUT_OWNER_IS_MAIN && before) {
        const ownerKeys = new Set(
          removed.flatMap((worktreeId) => [worktreeId, worktreeWorkspaceKey(worktreeId)])
        )
        const cachedRefs = cachedSessionRefsForSession(before, LOCAL_EXECUTION_HOST_ID)
        const refs = new Set<string>()
        if (cachedRefs) {
          for (const key of ownerKeys) {
            for (const ref of cachedRefs.refs.get(key) ?? []) {
              refs.add(ref)
            }
          }
          writtenScope = { workspaces: ownerKeys, ...(refs.size > 0 ? { refs } : {}) }
        }
        if (context.runtime.state.workspaceSession !== before) {
          noteSlicedSessionPatch(
            before,
            context.runtime.state.workspaceSession,
            [...ownerKeys],
            refs.size > 0 ? [...refs] : undefined
          )
        }
      }
      scheduleSave(
        context.scheduling,
        [WORKSPACE_SESSION_DOMAINS[0]],
        LOCAL_EXECUTION_HOST_ID,
        writtenScope
      )
    }
    return removed
  }
}

export function hasPersistedWorkspaceSession(
  owner: SessionHostPartitionOperations,
  hostId: WorkspaceSessionPartitionId
): boolean {
  return (
    hostId === LOCAL_EXECUTION_HOST_ID ||
    owner[sessionHostPartitionOperationsContext].runtime.state.workspaceSessionsByHostId?.[
      hostId
    ] !== undefined
  )
}

export function removeWorkspaceSessionOwnersInPartition(
  owner: SessionHostPartitionOperations,
  worktreeIds: Iterable<string>,
  resolved: WorkspaceSessionPartitionId,
  options: WorkspaceSessionOwnerRemovalOptions = {}
): void {
  if (!hasPersistedWorkspaceSession(owner, resolved)) {
    return
  }
  const ownerKeys = filterRemovablePartitionOwners(worktreeIds, resolved)
  if (ownerKeys.size === 0) {
    return
  }
  const { runtime, scheduling } = owner[sessionHostPartitionOperationsContext]
  const domains = [
    resolved === LOCAL_EXECUTION_HOST_ID ? 'workspaceSession' : 'workspaceSessionsByHostId'
  ]
  const forgot = forgetHeldWorktrees(runtime, resolved, ownerKeys)
  const current = owner.getWorkspaceSession(resolved)
  const cachedRefs = ORCA_LAYOUT_OWNER_IS_MAIN
    ? cachedSessionRefsForSession(current, resolved)
    : null
  let writtenScope: WrittenWorkspaceScope | undefined
  if (ORCA_LAYOUT_OWNER_IS_MAIN && cachedRefs) {
    const refs = new Set<string>()
    for (const key of ownerKeys) {
      for (const ref of cachedRefs.refs.get(key) ?? []) {
        refs.add(ref)
      }
    }
    writtenScope = { workspaces: ownerKeys, ...(refs.size > 0 ? { refs } : {}) }
  }
  const advanceTerminalTopologyRevision = options.advanceTerminalTopologyRevision ?? true
  const session = removeWorkspaceSessionOwners(current, ownerKeys, {
    advanceTerminalTopologyRevision
  })
  noteRuntimeTopologyChangesForOwners(runtime, resolved, ownerKeys, advanceTerminalTopologyRevision)
  if (!session || (ORCA_LAYOUT_OWNER_IS_MAIN && session === current)) {
    // A lone chooser has no saved record: the save still tells the layout its workspace went.
    const emptyScope = ORCA_LAYOUT_OWNER_IS_MAIN ? { workspaces: ownerKeys } : undefined
    return forgot ? scheduleSave(scheduling, domains, resolved, emptyScope) : undefined
  }
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    const refs = writtenScope?.refs?.size ? [...writtenScope.refs] : undefined
    noteSlicedSessionPatch(current, session, [...ownerKeys], refs)
  }
  // Releasing session ownership may unblock metadata pruning; no other signal covers this write.
  invalidateLocalWorktreeMetadataPruneInputs('session-owner-removed')
  if (resolved === LOCAL_EXECUTION_HOST_ID) {
    runtime.state.workspaceSession = session
  } else {
    // Whole-workspace drop clears the owner's stamp; do not re-stamp the removed key.
    storePartitionSession(runtime.state, resolved, session, { stampTeammateTabList: false })
  }
  scheduleSave(scheduling, domains, resolved, writtenScope)
}

export function setHostWorkspaceSession(
  owner: SessionHostPartitionOperations,
  hostId: WorkspaceSessionPartitionId,
  session: WorkspaceSessionState,
  written?: WrittenWorkspaceScope
): void {
  const { runtime, bindingRecovery, scheduling } = owner[sessionHostPartitionOperationsContext]
  const persisted = runtime.state.workspaceSessionsByHostId?.[hostId]
  const { nextSession, bindingsReplayed, saveScope } = normalizeHostWorkspaceSessionWrite(
    runtime,
    bindingRecovery,
    hostId,
    persisted,
    session,
    written
  )
  storePartitionSession(runtime.state, hostId, nextSession)
  const storedSession = runtime.state.workspaceSessionsByHostId?.[hostId] ?? nextSession
  if (ORCA_LAYOUT_OWNER_IS_MAIN && persisted && !bindingsReplayed && saveScope) {
    noteSlicedSessionPatch(
      persisted,
      storedSession,
      [...saveScope.workspaces],
      saveScope.refs?.size ? [...saveScope.refs] : undefined
    )
  }
  scheduleSave(scheduling, ['workspaceSessionsByHostId'], hostId, saveScope)
}

import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { pruneWorkspaceSessionBrowserHistory } from '../../../../shared/workspace-session/workspace-session-browser-history'

import { workspaceSessionPatchNeedsFullNormalization } from './terminal-session-cleanup'

import {
  deleteRetiredTerminalScrollbackSnapshots,
  setLocalWorkspaceSession
} from './workspace-session-snapshot-publication'
import { stripDeliveredParkedScrollbackForLeaf } from '../../../../shared/workspace-session/parked-scrollback-delivery-preservation'
import type { TerminalBindingRecoveryOperations } from '../terminal-bindings/terminal-binding-recovery'
import {
  sessionSnapshotOperationsContext,
  type SessionSnapshotOperationsContext,
  type SessionSnapshotOperationsRuntime
} from './session-snapshot-operations-context'

import {
  type SessionHostPartitionOperations,
  resolveHostId,
  setHostWorkspaceSession
} from './session-host-partitions'
import { storePartitionSession } from './teammate-tab-list-stamp'
import { withRequiredWorkspaceSessionMaps } from './workspace-session-required-maps'
import { dropClosedTerminalTabs } from '../../closed-terminal-tab-write-fence'
import { keepWslMoveFrozenSessionsForStore } from '../../moving-wsl-projects/terminal-state/wsl-move-session-freeze'
import { type WriteSchedulingOperations, scheduleSave } from '../profile-writing/write-scheduling'
import {
  membershipRewritesFor,
  withStoreRewrites,
  type WrittenWorkspaceScope
} from './workspace-session-write-listeners'
import { makePaneKey, parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { orderTerminalRowsByTabGroups } from '../../../../shared/workspace-layout/terminal-topology/terminal-row-order'
import { rowShareRef } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import { noteSlicedSessionPatch } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { noteRuntimeRevisionRaises } from './runtime-partition-topology-fence'
import { hasWslMoveFrozenSessions } from '../../moving-wsl-projects/quiescence/wsl-move-scope-guard'

export class SessionSnapshotOperations {
  readonly [sessionSnapshotOperationsContext]: SessionSnapshotOperationsContext

  constructor(
    runtime: SessionSnapshotOperationsRuntime,
    sessions: SessionHostPartitionOperations,
    bindingRecovery: TerminalBindingRecoveryOperations,
    scheduling: WriteSchedulingOperations
  ) {
    this[sessionSnapshotOperationsContext] = { runtime, sessions, bindingRecovery, scheduling }
  }

  /** `written`: the workspaces the caller changed, when it knows them; the Store's own rewrites can still widen it. */
  setWorkspaceSession(
    session: PersistedState['workspaceSession'],
    hostId?: string | null,
    written?: WrittenWorkspaceScope
  ): void {
    const resolved = resolveHostId(hostId)
    const { runtime } = this[sessionSnapshotOperationsContext]
    if (runtime.durableMutationPhase === 'rollback') {
      this.assertSnapshotAdmission(true)
      // The fieldwise rollback already preserves newer edits; renderer rebasing would undo it.
      this.publishSession(
        resolved === LOCAL_EXECUTION_HOST_ID
          ? keepWslMoveFrozenSessionsForStore(session, runtime.state.workspaceSession)
          : session,
        resolved
      )
      return
    }
    if (resolved === LOCAL_EXECUTION_HOST_ID) {
      this.assertSnapshotAdmission(true)
      setLocalWorkspaceSession(this, session, false, written)
      return
    }
    setHostWorkspaceSession(
      this[sessionSnapshotOperationsContext].sessions,
      resolved,
      session,
      written
    )
  }

  stageWorkspaceSessionBeforeUnload(
    session: PersistedState['workspaceSession'],
    hostId?: string | null,
    written?: WrittenWorkspaceScope
  ): void {
    const resolved = resolveHostId(hostId)
    if (resolved === LOCAL_EXECUTION_HOST_ID) {
      this.assertSnapshotAdmission()
      setLocalWorkspaceSession(this, session, true, written)
      return
    }
    setHostWorkspaceSession(
      this[sessionSnapshotOperationsContext].sessions,
      resolved,
      session,
      written
    )
  }

  patchWorkspaceSession(
    patch: WorkspaceSessionPatch,
    hostId?: string | null,
    written?: WrittenWorkspaceScope
  ): void {
    const resolved = resolveHostId(hostId)
    const previous = this[sessionSnapshotOperationsContext].sessions.getWorkspaceSession(resolved)
    // Scalar patches skip topology work; membership patches retain stale-binding protections.
    let next: WorkspaceSessionState = {
      ...previous,
      ...patch
    }
    if (workspaceSessionPatchNeedsFullNormalization(patch)) {
      this.setWorkspaceSession(next, resolved, written)
      return
    }
    if (Object.hasOwn(patch, 'browserUrlHistory')) {
      next = pruneWorkspaceSessionBrowserHistory(next)
    }
    const rewrites = membershipRewritesFor(written)
    // Unified-tab patches bypass full normalization but still need close tombstones.
    if (Object.hasOwn(patch, 'unifiedTabs')) {
      next = dropClosedTerminalTabs(next, undefined, rewrites?.worktreeIds)
    }
    if (resolved === LOCAL_EXECUTION_HOST_ID) {
      const { state } = this[sessionSnapshotOperationsContext].runtime
      next = keepWslMoveFrozenSessionsForStore(next, state.workspaceSession)
    }
    const topologyChanged =
      Object.hasOwn(patch, 'tabsByWorktree') ||
      Object.hasOwn(patch, 'tabGroups') ||
      Object.hasOwn(patch, 'unifiedTabs')
    this.publishSession(next, resolved, written, rewrites, topologyChanged, previous)
  }

  /** Relay ids and their ownership only: no rows change, so topology is untouched, and listeners hear
   *  only about the tabs whose relay ids changed. */
  patchWorkspaceSessionRelays(
    patch: Pick<
      WorkspaceSessionPatch,
      'remoteSessionIdsByTabId' | 'desktopRelayOwnerByTabId' | 'desktopRelayAdoptionVersion'
    >,
    hostId: string | null | undefined,
    changedTabIds: readonly string[]
  ): void {
    const resolved = resolveHostId(hostId)
    const session = this[sessionSnapshotOperationsContext].sessions.getWorkspaceSession(resolved)
    let next: WorkspaceSessionState = { ...session, ...patch }
    if (resolved === LOCAL_EXECUTION_HOST_ID) {
      next = keepWslMoveFrozenSessionsForStore(next, session)
    }
    if (!hasWslMoveFrozenSessions()) {
      noteSlicedSessionPatch(session, next, [])
    }
    const written = { workspaces: new Set<string>(), refs: new Set(changedTabIds.map(rowShareRef)) }
    this.publishSession(next, resolved, written, undefined, false)
  }

  /** Drops one pane's saved resume when `retire` accepts it. Topology is untouched, so rows keep
   *  their order and the next coalesced save persists it. */
  retireSleepingAgentSession(
    paneKey: string,
    retire: (saved: SleepingAgentSessionRecord) => boolean,
    hostId?: string | null
  ): boolean {
    const resolved = resolveHostId(hostId)
    const session = this[sessionSnapshotOperationsContext].sessions.getWorkspaceSession(resolved)
    const records = session.sleepingAgentSessionsByPaneKey
    const saved = records?.[paneKey]
    if (!records || !saved || !retire(saved)) {
      return false
    }
    this.assertSnapshotAdmission()
    const { [paneKey]: _retired, ...kept } = records
    let next: WorkspaceSessionState = { ...session, sleepingAgentSessionsByPaneKey: kept }
    if (resolved === LOCAL_EXECUTION_HOST_ID) {
      next = keepWslMoveFrozenSessionsForStore(next, session)
    }
    const pane = parsePaneKey(paneKey)
    const written: WrittenWorkspaceScope | undefined = pane
      ? {
          workspaces: new Set(saved.worktreeId ? [saved.worktreeId] : []),
          refs: new Set([rowShareRef(pane.tabId)])
        }
      : undefined
    this.publishSession(next, resolved, written, undefined, false, session)
    return true
  }

  /** Hold a parked pane's scrollback record and file until delivered to the showing window. */
  holdParkedScrollbackForDelivery(paneKey: string, snapshotRef?: string): void {
    const { pendingParkedScrollbackDeliveryRefs } = this[sessionSnapshotOperationsContext].runtime
    pendingParkedScrollbackDeliveryRefs.set(paneKey, snapshotRef ?? null)
  }

  /** Release a delivery hold without retiring the parked record (e.g. failed start or early exit). */
  releaseParkedScrollbackDeliveryHold(paneKey: string): void {
    const { pendingParkedScrollbackDeliveryRefs } = this[sessionSnapshotOperationsContext].runtime
    pendingParkedScrollbackDeliveryRefs.delete(paneKey)
  }

  /** Consume a pane's parked scrollback and retire its snapshot file once delivered to the showing window. */
  retireParkedScrollbackForPane(pane: {
    worktreeId: string
    tabId: string
    leafId: string
    hostId?: WorkspaceSessionPartitionId | null
  }): boolean {
    const resolved = resolveHostId(pane.hostId)
    const { runtime, sessions } = this[sessionSnapshotOperationsContext]
    runtime.pendingParkedScrollbackDeliveryRefs.delete(makePaneKey(pane.tabId, pane.leafId))
    const previous = sessions.getWorkspaceSession(resolved)
    const stripped = stripDeliveredParkedScrollbackForLeaf(previous, pane.tabId, pane.leafId)
    if (
      stripped === previous ||
      runtime.writesFrozen ||
      runtime.profileMaintenancePending ||
      runtime.quitFlushStarted
    ) {
      return false
    }
    const local = resolved === LOCAL_EXECUTION_HOST_ID
    const next = local ? keepWslMoveFrozenSessionsForStore(stripped, previous) : stripped
    if (local) {
      deleteRetiredTerminalScrollbackSnapshots(this, previous, next)
    }
    const scope = {
      workspaces: new Set([pane.worktreeId]),
      refs: new Set([rowShareRef(pane.tabId)])
    }
    this.publishSession(next, resolved, scope, undefined, false, previous)
    return true
  }

  /** Main's retirement of an exited terminal's surface: `retire` only removes from the stored
   *  session, inside `written`, so the whole-session normalization a window snapshot needs is
   *  skipped. */
  retireTerminalSurfaceRows(
    retire: (current: WorkspaceSessionState) => WorkspaceSessionState,
    written: WrittenWorkspaceScope,
    hostId?: string | null
  ): boolean {
    const resolved = resolveHostId(hostId)
    const { runtime, sessions } = this[sessionSnapshotOperationsContext]
    const previous = sessions.getWorkspaceSession(resolved)
    const retired = retire(previous)
    if (retired === previous) {
      return false
    }
    const local = resolved === LOCAL_EXECUTION_HOST_ID
    if (local) {
      this.assertSnapshotAdmission(true)
    }
    if (runtime.durableMutationPhase === 'rollback') {
      // As setWorkspaceSession does mid-rollback: no rebasing, whole-partition scope.
      this.publishSession(
        local ? keepWslMoveFrozenSessionsForStore(retired, previous) : retired,
        resolved
      )
      return true
    }
    const rewrites = membershipRewritesFor(written)
    let next = dropClosedTerminalTabs(retired, undefined, rewrites?.worktreeIds)
    if (local) {
      next = keepWslMoveFrozenSessionsForStore(next, previous)
      deleteRetiredTerminalScrollbackSnapshots(this, previous, next)
    }
    // A paired server's window saves omit revisions; fence them as the host write does.
    noteRuntimeRevisionRaises(runtime, resolved, next, previous)
    this.publishSession(next, resolved, written, rewrites, true, previous)
    return true
  }

  /** `rewrites` collects what the Store's own normalization changed for a scoped write. */
  private publishSession(
    session: WorkspaceSessionState,
    hostId: WorkspaceSessionPartitionId,
    written?: WrittenWorkspaceScope,
    rewrites = membershipRewritesFor(written),
    topologyChanged = true,
    previous?: WorkspaceSessionState
  ): void {
    if (topologyChanged) {
      session = orderTerminalRowsByTabGroups(session, rewrites?.worktreeIds)
    }
    const scope = withStoreRewrites(written, rewrites)
    const { runtime, scheduling } = this[sessionSnapshotOperationsContext]
    if (hostId === LOCAL_EXECUTION_HOST_ID) {
      runtime.state.workspaceSession = session
    } else {
      storePartitionSession(runtime.state, hostId, withRequiredWorkspaceSessionMaps(session))
    }
    if (previous && scope && !hasWslMoveFrozenSessions()) {
      // Note the object readers will hold: a partition store wraps the session it is given.
      noteSlicedSessionPatch(
        previous,
        this[sessionSnapshotOperationsContext].sessions.getWorkspaceSession(hostId),
        [...scope.workspaces],
        scope.refs?.size ? [...scope.refs] : undefined
      )
    }
    scheduleSave(
      scheduling,
      hostId === LOCAL_EXECUTION_HOST_ID ? ['workspaceSession'] : ['workspaceSessionsByHostId'],
      hostId,
      scope
    )
  }

  private assertSnapshotAdmission(allowAdmittedMutation = false): void {
    const { runtime } = this[sessionSnapshotOperationsContext]
    if (
      runtime.writesFrozen ||
      ((runtime.profileMaintenancePending || runtime.quitFlushStarted) &&
        !(allowAdmittedMutation && runtime.durableMutationPhase !== null))
    ) {
      throw new Error('Profile maintenance or finalization is blocking new terminal snapshot work')
    }
  }
}

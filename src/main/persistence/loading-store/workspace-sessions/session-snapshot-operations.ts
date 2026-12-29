import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'
import type { RecoveredText } from '../../../../shared/workspace-session/recovered-text'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { SleepingAgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-resume'
import { pruneWorkspaceSessionBrowserHistory } from '../../../../shared/workspace-session/workspace-session-browser-history'

import { workspaceSessionPatchNeedsFullNormalization } from './terminal-session-cleanup'

import type { LocalSessionPublication } from './workspace-session-snapshot-publication'
import type { StoreRuntimeState } from '../store-runtime-state'

import { type SessionHostPartitionOperations, resolveHostId } from './session-host-partitions'
import { storePartitionSession } from './teammate-tab-list-stamp'
import { withRequiredWorkspaceSessionMaps } from './workspace-session-required-maps'
import { withoutRecoveredTexts } from '../../restoring-sessions/missing-workspace-unsaved-texts'
import { dropClosedTerminalTabs } from '../../closed-terminal-tab-write-fence'
import { keepWslMoveFrozenSessionsForStore } from '../../moving-wsl-projects/terminal-state/wsl-move-session-freeze'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import {
  membershipRewritesFor,
  withStoreRewrites,
  type WrittenWorkspaceScope
} from './workspace-session-write-listeners'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { orderTerminalRowsByTabGroups } from '../../../../shared/workspace-layout/terminal-topology/terminal-row-order'
import type { LayoutClientVisibility } from '#shared/workspace-layout/client-views/workspace-layout-client-visibility'
import { withSavedGroupsEqualized } from '#shared/workspace-layout/tab-groups/equalize-changed-groups'
import { rowShareRef } from '../../../../shared/workspace-layout/persistence/workspace-layout-load-slice'
import { noteSlicedSessionPatch } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { noteRuntimeRevisionRaises } from './runtime-partition-topology-fence'
import { hasWslMoveFrozenSessions } from '../../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { writeRestorable } from '../../terminal-topology/command-application/restorable-write'
import { verifyRowOrderOracle } from './session-save-scoping-oracle'

export class SessionSnapshotOperations {
  constructor(
    private readonly runtime: Pick<StoreRuntimeState, 'admission' | 'state'>,
    private readonly sessions: SessionHostPartitionOperations,
    private readonly localSession: LocalSessionPublication,
    private readonly scheduling: WriteSchedulingOperations
  ) {}

  /** `written`: the workspaces the caller changed, when it knows them; the Store's own rewrites can still widen it. */
  setWorkspaceSession(
    session: PersistedState['workspaceSession'],
    hostId?: string | null,
    written?: WrittenWorkspaceScope
  ): void {
    const resolved = resolveHostId(hostId)
    const { runtime } = this
    if (runtime.admission.mutationPhase === 'rollback') {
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
      this.localSession.publish(session, false, written)
      return
    }
    this.sessions.setHostWorkspaceSession(resolved, session, written)
  }

  stageWorkspaceSessionBeforeUnload(
    session: PersistedState['workspaceSession'],
    hostId?: string | null,
    written?: WrittenWorkspaceScope
  ): void {
    const resolved = resolveHostId(hostId)
    if (resolved === LOCAL_EXECUTION_HOST_ID) {
      this.assertSnapshotAdmission()
      this.localSession.publish(session, true, written)
      return
    }
    this.sessions.setHostWorkspaceSession(resolved, session, written)
  }

  patchWorkspaceSession(
    patch: WorkspaceSessionPatch,
    hostId?: string | null,
    written?: WrittenWorkspaceScope
  ): void {
    const resolved = resolveHostId(hostId)
    const previous = this.sessions.getWorkspaceSession(resolved)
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
      const { state } = this.runtime
      next = keepWslMoveFrozenSessionsForStore(next, state.workspaceSession)
    }
    const topologyChanged =
      Object.hasOwn(patch, 'tabsByWorktree') ||
      Object.hasOwn(patch, 'tabGroups') ||
      Object.hasOwn(patch, 'unifiedTabs')
    this.publishSession(next, resolved, written, rewrites, topologyChanged, previous)
  }

  /** Replaces or removes (`null`) one pane's saved resume; returns an undo, or `null` when
   *  unchanged. Topology is untouched, so rows keep their order and the next coalesced save
   *  persists it. */
  editSleepingAgentSession(
    paneKey: string,
    edit: (saved: SleepingAgentSessionRecord) => SleepingAgentSessionRecord | null | undefined,
    hostId?: string | null
  ): (() => void) | null {
    const resolved = resolveHostId(hostId)
    const session = this.sessions.getWorkspaceSession(resolved)
    const records = session.sleepingAgentSessionsByPaneKey
    const saved = records?.[paneKey]
    if (!records || !saved) {
      return null
    }
    const replacement = edit(saved)
    if (replacement === undefined || replacement === saved) {
      return null
    }
    this.assertSnapshotAdmission()
    let kept: Record<string, SleepingAgentSessionRecord>
    if (replacement === null) {
      const { [paneKey]: _retired, ...rest } = records
      kept = rest
    } else {
      kept = { ...records, [paneKey]: replacement }
    }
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
    const stored =
      resolved === LOCAL_EXECUTION_HOST_ID ? next : withRequiredWorkspaceSessionMaps(next)
    // Store the exact object without rewrapping or re-stamping so rollback restores exact references.
    const assign = (value: WorkspaceSessionState): void => {
      this.storeHostSession(resolved, value, { stampTeammateTabList: false })
    }
    const undo = writeRestorable(() => this.sessions.getWorkspaceSession(resolved), assign, stored)
    this.notifyPublishedSession(session, stored, resolved, written)
    return undo
  }

  /** Drops saved texts that files of their own hold now. Topology is untouched. */
  retireRecoveredTexts(recovered: readonly RecoveredText[], hostId?: string | null): void {
    const resolved = resolveHostId(hostId)
    const session = this.sessions.getWorkspaceSession(resolved)
    const left = withoutRecoveredTexts(session, recovered)
    if (!left) {
      return
    }
    this.assertSnapshotAdmission()
    let next: WorkspaceSessionState = { ...session, openFilesByWorktree: left.openFilesByWorktree }
    if (resolved === LOCAL_EXECUTION_HOST_ID) {
      next = keepWslMoveFrozenSessionsForStore(next, session)
    }
    this.publishSession(next, resolved, { workspaces: left.changed }, undefined, false, session)
  }

  /** Main's retirement of an exited terminal's surface: `retire` only removes from the stored
   *  session, inside `written`, so the whole-session normalization a window snapshot needs is
   *  skipped. */
  retireTerminalSurfaceRows(
    retire: (current: WorkspaceSessionState) => WorkspaceSessionState,
    written: WrittenWorkspaceScope,
    hostId?: string | null,
    equalizeIn: readonly LayoutClientVisibility[] = [{ tab: () => true }]
  ): boolean {
    const resolved = resolveHostId(hostId)
    const { runtime, sessions } = this
    const previous = sessions.getWorkspaceSession(resolved)
    let retired = retire(previous)
    if (retired === previous) {
      return false
    }
    if (runtime.state.settings.autoEqualizeTabGroups) {
      for (const key of written.workspaces) {
        retired = withSavedGroupsEqualized(previous, retired, key, equalizeIn)
      }
    }
    const local = resolved === LOCAL_EXECUTION_HOST_ID
    if (local) {
      this.assertSnapshotAdmission(true)
    }
    if (runtime.admission.mutationPhase === 'rollback') {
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
      this.localSession.deleteRetiredScrollback(previous, next)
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
      const beforeRowOrder = session
      const rowReordered = rewrites ? new Set<string>() : undefined
      session = orderTerminalRowsByTabGroups(session, rowReordered, previous)
      if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
        verifyRowOrderOracle(beforeRowOrder, session, rowReordered)
      }
      if (rewrites && rowReordered) {
        for (const worktreeId of rowReordered) {
          rewrites.worktreeIds.add(worktreeId)
        }
      }
    }
    const scope = withStoreRewrites(written, rewrites)
    this.storeHostSession(
      hostId,
      hostId === LOCAL_EXECUTION_HOST_ID ? session : withRequiredWorkspaceSessionMaps(session)
    )
    this.notifyPublishedSession(previous, this.sessions.getWorkspaceSession(hostId), hostId, scope)
  }

  private storeHostSession(
    hostId: WorkspaceSessionPartitionId,
    session: WorkspaceSessionState,
    options?: { stampTeammateTabList?: boolean }
  ): void {
    if (hostId === LOCAL_EXECUTION_HOST_ID) {
      this.runtime.state.workspaceSession = session
    } else {
      storePartitionSession(this.runtime.state, hostId, session, options)
    }
  }

  private notifyPublishedSession(
    previous: WorkspaceSessionState | undefined,
    stored: WorkspaceSessionState,
    hostId: WorkspaceSessionPartitionId,
    scope: WrittenWorkspaceScope | undefined
  ): void {
    if (previous && scope && !hasWslMoveFrozenSessions()) {
      // Note the object readers will hold: a partition store wraps the session it is given.
      noteSlicedSessionPatch(
        previous,
        stored,
        [...scope.workspaces],
        scope.refs?.size ? [...scope.refs] : undefined
      )
    }
    this.scheduling.scheduleSave(
      hostId === LOCAL_EXECUTION_HOST_ID ? ['workspaceSession'] : ['workspaceSessionsByHostId'],
      hostId,
      scope
    )
  }

  private assertSnapshotAdmission(allowAdmittedMutation = false): void {
    const { admission } = this.runtime
    if (
      admission.writesFrozen ||
      (admission.isFinalizing && !(allowAdmittedMutation && admission.mutationPhase !== null))
    ) {
      throw new Error('Profile maintenance or finalization is blocking new terminal snapshot work')
    }
  }
}

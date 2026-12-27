import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { WORKSPACE_SESSION_DOMAINS } from '../../workspace-session-domains'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { sanitizeWorkspaceSessionTerminalRetirements } from '../../../runtime/terminal/surface/mobile-session-terminal-persistence-retirement'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { setMigrationUnsupportedPty } from '../../../agent-hooks/observations/migration-unsupported-pty-state'
import { pruneLocalTerminalScrollbackBuffers } from '../../../../shared/workspace-session/workspace-session-terminal-buffers'
import { pruneWorkspaceSessionBrowserHistory } from '../../../../shared/workspace-session/workspace-session-browser-history'
import { migrateWorkspaceSessionTerminalScrollbackSnapshots } from '../../../pty/scrollback/terminal-scrollback-snapshots'
import {
  deleteRemovedTerminalScrollbackSnapshotsAsync,
  migrateWorkspaceSessionTerminalScrollbackSnapshotsAsync
} from '../../../pty/scrollback/terminal-scrollback-snapshot-async-migration'
import { preserveRuntimeAuthoredWorkspaceSessionFields } from '../../runtime-authored-workspace-session-fields'
import { dropClosedTerminalTabs } from '../../closed-terminal-tab-write-fence'
import { keepWslMoveFrozenSessionsForStore } from '../../moving-wsl-projects/terminal-state/wsl-move-session-freeze'
import { registerPersistedPaneKeyAlias } from '../../restoring-sessions/pane-alias-normalization'
import {
  normalizeWorkspaceSessionPaneIdentities,
  remapSshRemotePtyLeaseLeafIds,
  type WorkspaceSessionPaneIdentityRemap
} from '../../restoring-sessions/workspace-pane-normalization'
import { remapActivityMarkPaneKeys } from '../../restoring-sessions/pane-key-remapping'
import { deleteRemovedTerminalScrollbackSnapshots } from './terminal-session-cleanup'
import { preserveMissingWorkspaceSessionTerminalBindings } from './workspace-session-terminal-binding-replay'
import type { StoreRuntimeState } from '../store-runtime-state'
import type { MembershipRewrites } from '../../../runtime/terminal/surface/workspace-session-membership-rewrites'
import type { WriteSchedulingOperations } from '../profile-writing/write-scheduling'
import type { TerminalBindingRecoveryOperations } from '../terminal-bindings/terminal-binding-recovery'
import type { SessionHostPartitionOperations } from './session-host-partitions'
import {
  membershipRewritesFor,
  withStoreRewrites,
  type WrittenWorkspaceScope
} from './workspace-session-write-listeners'
import { orderTerminalRowsByTabGroups } from '../../../../shared/workspace-layout/terminal-topology/terminal-row-order'
import { noteSlicedSessionPatch } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-refs-cache'
import { hasWslMoveFrozenSessions } from '../../moving-wsl-projects/quiescence/wsl-move-scope-guard'
import {
  verifyBindingReplayOracle,
  verifyMembershipRebaseOracle,
  verifyPaneNormalizationOracle,
  verifyRowOrderOracle
} from './session-save-scoping-oracle'

type LocalSessionRuntime = Pick<
  StoreRuntimeState,
  'migrationScrollback' | 'pendingWork' | 'state' | 'terminalScrollbackSnapshotStorage'
>

/** Publishes a window's snapshot of the local session, keeping what main knows better, and its scrollback files. */
export class LocalSessionPublication {
  constructor(
    private readonly runtime: LocalSessionRuntime,
    private readonly sessions: SessionHostPartitionOperations,
    private readonly bindingRecovery: TerminalBindingRecoveryOperations,
    private readonly scheduling: WriteSchedulingOperations
  ) {}

  publish(
    session: PersistedState['workspaceSession'],
    deferSnapshotFiles = false,
    written?: WrittenWorkspaceScope
  ): void {
    const { runtime } = this
    const prior = runtime.state.workspaceSession
    const rewrites = membershipRewritesFor(written)
    // A prune can strip scrollback from workspaces the caller never named.
    let pruned = false
    const pruneScrollback = (next: WorkspaceSessionState): WorkspaceSessionState => {
      const kept = pruneLocalTerminalScrollbackBuffers(next, runtime.state.repos)
      pruned ||= kept !== next
      return kept
    }
    session = keepWslMoveFrozenSessionsForStore(session, prior)
    // Quit staging bypasses caller guards; preserve runtime fields at the shared write boundary.
    session = dropClosedTerminalTabs(
      preserveRuntimeAuthoredWorkspaceSessionFields(session, prior),
      undefined,
      rewrites?.worktreeIds
    )
    const beforeSanitize = session
    const sanitizeRewrites = rewrites
      ? { worktreeIds: new Set<string>(), tabIds: new Set<string>(), whole: false }
      : undefined
    session = sanitizeWorkspaceSessionTerminalRetirements(session, prior, sanitizeRewrites)
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      verifyMembershipRebaseOracle(beforeSanitize, prior, session, sanitizeRewrites)
    }
    addRewrites(rewrites, sanitizeRewrites)
    const afterFirstPrune = pruneScrollback(session)
    const tabsAfterFirstPrune = afterFirstPrune.tabsByWorktree
    const layoutsAfterFirstPrune = afterFirstPrune.terminalLayoutsByTabId
    const scrollbackAfterFirstPrune = afterFirstPrune.localOnlyScrollbackByTabId
    session = pruneWorkspaceSessionBrowserHistory(afterFirstPrune)

    // Recover bindings from stale pre-spawn snapshots without reviving proven closes.
    const sshLeases = runtime.state.sshRemotePtyLeases ?? []
    const leaseTabIds =
      sshLeases.length > 0
        ? new Set(sshLeases.flatMap((lease) => (lease.tabId ? [lease.tabId] : [])))
        : undefined
    const normalized = normalizeWorkspaceSessionPaneIdentities(
      session,
      prior?.terminalLayoutsByTabId,
      {
        skipUnchangedNormalized: true,
        remapTabIds: leaseTabIds
      }
    )
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      verifyPaneNormalizationOracle(normalized, prior?.terminalLayoutsByTabId, leaseTabIds)
    }
    for (const entry of normalized.migrationUnsupportedEntries) {
      setMigrationUnsupportedPty(entry)
    }
    const remappedUi = remapActivityMarkPaneKeys(
      runtime.state.ui,
      normalized.leafIdByInputLeafIdByTabId
    )
    const uiRemapped = remappedUi !== undefined && remappedUi !== runtime.state.ui
    if (uiRemapped) {
      runtime.state.ui = remappedUi
    }
    for (const entry of normalized.legacyPaneKeyAliasEntries) {
      registerPersistedPaneKeyAlias(entry)
    }
    session = normalized.session
    const remapsByHostId = new Map<WorkspaceSessionPartitionId, WorkspaceSessionPaneIdentityRemap>([
      [LOCAL_EXECUTION_HOST_ID, normalized]
    ])
    const remappedLeases = remapSshRemotePtyLeaseLeafIds(
      runtime.state.sshRemotePtyLeases ?? [],
      remapsByHostId,
      new Set(this.sessions.getWorkspaceSessionHostIds())
    )
    if (remappedLeases.changed) {
      runtime.state.sshRemotePtyLeases = remappedLeases.leases
    }
    const afterReplay = preserveMissingWorkspaceSessionTerminalBindings(
      session,
      prior,
      this.bindingRecovery
    )
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      verifyBindingReplayOracle(session, prior, this.bindingRecovery, afterReplay)
    }
    const bindingsReplayed = afterReplay !== session
    session = afterReplay
    // Re-prune only when pane normalization or binding recovery actually changed a prune input.
    if (
      session.tabsByWorktree !== tabsAfterFirstPrune ||
      session.terminalLayoutsByTabId !== layoutsAfterFirstPrune ||
      session.localOnlyScrollbackByTabId !== scrollbackAfterFirstPrune
    ) {
      session = pruneScrollback(session)
    }
    let migratedTabIds: readonly string[] = []
    if (!deferSnapshotFiles) {
      const migratedScrollback = migrateWorkspaceSessionTerminalScrollbackSnapshots(
        session,
        runtime.terminalScrollbackSnapshotStorage
      )
      session = migratedScrollback.session
      migratedTabIds = migratedScrollback.tabIds
      deleteRemovedTerminalScrollbackSnapshots(
        prior,
        session,
        runtime.terminalScrollbackSnapshotStorage,
        runtime.migrationScrollback.refs
      )
    }
    // Apply group ordering after prior steps finish rebasing stored rows.
    const beforeRowOrder = session
    const rowReordered = rewrites ? new Set<string>() : undefined
    session = orderTerminalRowsByTabGroups(session, rowReordered, prior)
    if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
      verifyRowOrderOracle(beforeRowOrder, session, rowReordered)
    }
    addRewrites(rewrites, rowReordered && { worktreeIds: rowReordered })
    // Pane normalization rewrites only the layouts of the tabs it names.
    const saveScope =
      uiRemapped || remappedLeases.changed || pruned
        ? undefined
        : withStoreRewrites(written, rewrites, [...migratedTabIds, ...normalized.changedTabIds])
    if (prior && !bindingsReplayed && saveScope && !hasWslMoveFrozenSessions()) {
      noteSlicedSessionPatch(
        prior,
        session,
        [...saveScope.workspaces],
        saveScope.refs?.size ? [...saveScope.refs] : undefined
      )
    }
    runtime.state.workspaceSession = session
    if (deferSnapshotFiles) {
      this.enqueueSnapshotFileWork(prior, session)
    }
    if (uiRemapped) {
      // UI remaps include protected fields, so keep the complete serializer boundary.
      this.scheduling.scheduleSave(
        [WORKSPACE_SESSION_DOMAINS[0], 'ui', 'sshRemotePtyLeases'],
        LOCAL_EXECUTION_HOST_ID
      )
    } else {
      this.scheduling.scheduleSave(
        remappedLeases.changed ? ['workspaceSession', 'sshRemotePtyLeases'] : ['workspaceSession'],
        LOCAL_EXECUTION_HOST_ID,
        saveScope
      )
    }
  }

  private enqueueSnapshotFileWork(
    prior: WorkspaceSessionState | undefined,
    staged: WorkspaceSessionState
  ): void {
    const { runtime } = this
    const previous = runtime.pendingWork.snapshotFileWork ?? Promise.resolve()
    const work = previous
      .then(async () => {
        if (runtime.state.workspaceSession !== staged) {
          if (runtime.state.workspaceSession) {
            await deleteRemovedTerminalScrollbackSnapshotsAsync(
              prior,
              runtime.state.workspaceSession,
              runtime.terminalScrollbackSnapshotStorage,
              runtime.migrationScrollback.refs
            )
          }
          return
        }
        const migrated = await migrateWorkspaceSessionTerminalScrollbackSnapshotsAsync(
          staged,
          runtime.terminalScrollbackSnapshotStorage
        )
        const current =
          runtime.state.workspaceSession === staged ? migrated : runtime.state.workspaceSession
        if (runtime.state.workspaceSession === staged) {
          runtime.state.workspaceSession = migrated
        } else if (current) {
          await deleteRemovedTerminalScrollbackSnapshotsAsync(
            migrated,
            current,
            runtime.terminalScrollbackSnapshotStorage,
            runtime.migrationScrollback.refs
          )
        }
        if (current) {
          await deleteRemovedTerminalScrollbackSnapshotsAsync(
            prior,
            current,
            runtime.terminalScrollbackSnapshotStorage,
            runtime.migrationScrollback.refs
          )
        }
      })
      .catch((error) => {
        console.error('[terminal-scrollback] Failed to prepare unload snapshots:', error)
      })
    runtime.pendingWork.trackSnapshotFileWork(work)
  }

  /** Scrollback files of rows a removal-only write dropped, deleted off the main thread. */
  deleteRetiredScrollback(prior: WorkspaceSessionState, next: WorkspaceSessionState): void {
    const { runtime } = this
    deleteRemovedTerminalScrollbackSnapshotsAsync(
      prior,
      next,
      runtime.terminalScrollbackSnapshotStorage,
      runtime.migrationScrollback.refs
    ).catch((error) => {
      console.error('[terminal-scrollback] Failed to delete retired snapshots:', error)
    })
  }
}

function addRewrites(
  rewrites: MembershipRewrites | undefined,
  added: (Pick<MembershipRewrites, 'worktreeIds'> & Partial<MembershipRewrites>) | undefined
): void {
  if (!rewrites || !added) {
    return
  }
  for (const worktreeId of added.worktreeIds) {
    rewrites.worktreeIds.add(worktreeId)
  }
  for (const tabId of added.tabIds ?? []) {
    rewrites.tabIds.add(tabId)
  }
  rewrites.whole ||= added.whole ?? false
}

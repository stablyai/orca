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
import { keepWslMoveFrozenSessionsForWindowSave } from '../../moving-wsl-projects/terminal-state/wsl-move-session-freeze'
import { registerPersistedPaneKeyAlias } from '../../restoring-sessions/pane-alias-normalization'
import {
  normalizeWorkspaceSessionPaneIdentities,
  remapSshRemotePtyLeaseLeafIds,
  type WorkspaceSessionPaneIdentityRemap
} from '../../restoring-sessions/workspace-pane-normalization'
import { remapActivityMarkPaneKeys } from '../../restoring-sessions/pane-key-remapping'
import { deleteRemovedTerminalScrollbackSnapshots } from './terminal-session-cleanup'
import { preserveMissingWorkspaceSessionTerminalBindings } from './workspace-session-terminal-binding-replay'
import type { SessionSnapshotOperations } from './session-snapshot-operations'
import { getSessionSnapshotOperationsContext } from './session-snapshot-operations-context'
import { scheduleSave } from '../profile-writing/write-scheduling'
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

export function setLocalWorkspaceSession(
  owner: SessionSnapshotOperations,
  session: PersistedState['workspaceSession'],
  deferSnapshotFiles = false,
  written?: WrittenWorkspaceScope
): void {
  const context = getSessionSnapshotOperationsContext(owner)
  const prior = context.runtime.state.workspaceSession
  const rewrites = membershipRewritesFor(written)
  // A prune can strip scrollback from workspaces the caller never named.
  let pruned = false
  const pruneScrollback = (next: WorkspaceSessionState): WorkspaceSessionState => {
    const kept = pruneLocalTerminalScrollbackBuffers(next, context.runtime.state.repos)
    pruned ||= kept !== next
    return kept
  }
  session = keepWslMoveFrozenSessionsForWindowSave(session, prior, context.runtime.state.repos)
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
  if (rewrites && sanitizeRewrites) {
    for (const worktreeId of sanitizeRewrites.worktreeIds) {
      rewrites.worktreeIds.add(worktreeId)
    }
    for (const tabId of sanitizeRewrites.tabIds) {
      rewrites.tabIds.add(tabId)
    }
    rewrites.whole ||= sanitizeRewrites.whole
  }
  const afterFirstPrune = pruneScrollback(session)
  const tabsAfterFirstPrune = afterFirstPrune.tabsByWorktree
  const layoutsAfterFirstPrune = afterFirstPrune.terminalLayoutsByTabId
  const scrollbackAfterFirstPrune = afterFirstPrune.localOnlyScrollbackByTabId
  session = pruneWorkspaceSessionBrowserHistory(afterFirstPrune)

  // Recover bindings from stale pre-spawn snapshots without reviving proven closes.
  const sshLeases = context.runtime.state.sshRemotePtyLeases ?? []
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
    context.runtime.state.ui,
    normalized.leafIdByInputLeafIdByTabId
  )
  const uiRemapped = remappedUi !== undefined && remappedUi !== context.runtime.state.ui
  if (uiRemapped) {
    context.runtime.state.ui = remappedUi
  }
  for (const entry of normalized.legacyPaneKeyAliasEntries) {
    registerPersistedPaneKeyAlias(entry)
  }
  session = normalized.session
  const remapsByHostId = new Map<WorkspaceSessionPartitionId, WorkspaceSessionPaneIdentityRemap>([
    [LOCAL_EXECUTION_HOST_ID, normalized]
  ])
  const remappedLeases = remapSshRemotePtyLeaseLeafIds(
    context.runtime.state.sshRemotePtyLeases ?? [],
    remapsByHostId,
    new Set(context.sessions.getWorkspaceSessionHostIds())
  )
  if (remappedLeases.changed) {
    context.runtime.state.sshRemotePtyLeases = remappedLeases.leases
  }
  const afterReplay = preserveMissingWorkspaceSessionTerminalBindings(
    session,
    prior,
    context.bindingRecovery
  )
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyBindingReplayOracle(session, prior, context.bindingRecovery, afterReplay)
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
      context.runtime.terminalScrollbackSnapshotStorage
    )
    session = migratedScrollback.session
    migratedTabIds = migratedScrollback.tabIds
    deleteRemovedTerminalScrollbackSnapshots(
      prior,
      session,
      context.runtime.terminalScrollbackSnapshotStorage,
      retainedScrollbackRefs(context.runtime)
    )
  }
  // Apply group ordering after prior steps finish rebasing stored rows.
  const beforeRowOrder = session
  const rowReordered = rewrites ? new Set<string>() : undefined
  session = orderTerminalRowsByTabGroups(session, rowReordered, prior)
  if (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') {
    verifyRowOrderOracle(beforeRowOrder, session, rowReordered)
  }
  if (rewrites && rowReordered) {
    for (const worktreeId of rowReordered) {
      rewrites.worktreeIds.add(worktreeId)
    }
  }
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
  context.runtime.state.workspaceSession = session
  if (deferSnapshotFiles) {
    enqueueTerminalScrollbackSnapshotWork(owner, prior, session)
  }
  if (uiRemapped) {
    // UI remaps include protected fields, so keep the complete serializer boundary.
    scheduleSave(
      context.scheduling,
      [WORKSPACE_SESSION_DOMAINS[0], 'ui', 'sshRemotePtyLeases'],
      LOCAL_EXECUTION_HOST_ID
    )
  } else {
    scheduleSave(
      context.scheduling,
      remappedLeases.changed ? ['workspaceSession', 'sshRemotePtyLeases'] : ['workspaceSession'],
      LOCAL_EXECUTION_HOST_ID,
      saveScope
    )
  }
}

export function enqueueTerminalScrollbackSnapshotWork(
  owner: SessionSnapshotOperations,
  prior: WorkspaceSessionState | undefined,
  staged: WorkspaceSessionState
): void {
  const context = getSessionSnapshotOperationsContext(owner)
  const previous = context.runtime.pendingSnapshotFileWork ?? Promise.resolve()
  const work = previous
    .then(async () => {
      if (context.runtime.state.workspaceSession !== staged) {
        if (context.runtime.state.workspaceSession) {
          await deleteRemovedTerminalScrollbackSnapshotsAsync(
            prior,
            context.runtime.state.workspaceSession,
            context.runtime.terminalScrollbackSnapshotStorage,
            retainedScrollbackRefs(context.runtime)
          )
        }
        return
      }
      const migrated = await migrateWorkspaceSessionTerminalScrollbackSnapshotsAsync(
        staged,
        context.runtime.terminalScrollbackSnapshotStorage
      )
      const current =
        context.runtime.state.workspaceSession === staged
          ? migrated
          : context.runtime.state.workspaceSession
      if (context.runtime.state.workspaceSession === staged) {
        context.runtime.state.workspaceSession = migrated
      } else if (current) {
        await deleteRemovedTerminalScrollbackSnapshotsAsync(
          migrated,
          current,
          context.runtime.terminalScrollbackSnapshotStorage,
          retainedScrollbackRefs(context.runtime)
        )
      }
      if (current) {
        await deleteRemovedTerminalScrollbackSnapshotsAsync(
          prior,
          current,
          context.runtime.terminalScrollbackSnapshotStorage,
          retainedScrollbackRefs(context.runtime)
        )
      }
    })
    .catch((error) => {
      console.error('[terminal-scrollback] Failed to prepare unload snapshots:', error)
    })
    .finally(() => {
      if (context.runtime.pendingSnapshotFileWork === work) {
        context.runtime.pendingSnapshotFileWork = null
      }
    })
  context.runtime.pendingSnapshotFileWork = work
}

/** Scrollback files of rows a removal-only write dropped, deleted off the main thread. */
export function deleteRetiredTerminalScrollbackSnapshots(
  owner: SessionSnapshotOperations,
  prior: WorkspaceSessionState,
  next: WorkspaceSessionState
): void {
  const { runtime } = getSessionSnapshotOperationsContext(owner)
  deleteRemovedTerminalScrollbackSnapshotsAsync(
    prior,
    next,
    runtime.terminalScrollbackSnapshotStorage,
    retainedScrollbackRefs(runtime)
  ).catch((error) => {
    console.error('[terminal-scrollback] Failed to delete retired snapshots:', error)
  })
}

function retainedScrollbackRefs(runtime: {
  retainedScrollbackRefsByMigrationId: ReadonlyMap<string, ReadonlySet<string>>
}): ReadonlySet<string> {
  return new Set(
    [...runtime.retainedScrollbackRefsByMigrationId.values()].flatMap((refs) => [...refs])
  )
}

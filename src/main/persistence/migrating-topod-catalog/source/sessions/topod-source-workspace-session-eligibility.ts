import { isWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import {
  topodMigrationOwnerKeyIsAmbiguous,
  topodMigrationOwnerMatchesScope,
  topodMigrationOwnsRepoId,
  topodMigrationScopeOwnsWholeHost,
  unqualifyTopodMigrationOwnerKey,
  type TopodMigrationSourceScope
} from '../catalog/topod-source-scope'
import {
  paneBelongsToTabs,
  paneBelongsToTerminalLayout
} from '../../../../../shared/workspace-session/workspace-session-pane-ownership'

/** Name unsupported live work and remedies; stale/unowned rows stay in the retained profile. */
export function collectUnsupportedSessionItems(
  session: WorkspaceSessionState,
  scope: TopodMigrationSourceScope,
  sourceHostPartition: boolean,
  terminalTabIds: ReadonlySet<string>,
  /** A resume record is orphaned only if no partition lists its tab. */
  sourceTerminalTabIds: ReadonlySet<string>
): string[] {
  const owns = (ownerKey: string): boolean => topodMigrationOwnerMatchesScope(ownerKey, scope)
  // A WSL move takes some of host `local`'s projects; the others, and rows a past move retained,
  // stay on this desktop untouched, so only the selected projects' rows can refuse it.
  const wholeHost = sourceHostPartition && topodMigrationScopeOwnsWholeHost(scope)
  // In a WSL move, an unattributable key that may be the selected project's refuses rather than
  // staying behind; an SSH conversion keeps its own matching.
  const matches = (ownerKey: string): boolean =>
    Boolean(ownerKey) &&
    (wholeHost ||
      owns(ownerKey) ||
      (scope.kind === 'local-wsl' && topodMigrationOwnerKeyIsAmbiguous(ownerKey, scope)))
  const items: string[] = []
  // Foreign projects stay behind; unsaved drafts still require preservation.
  if (wholeHost) {
    for (const [ownerKey, files] of Object.entries(session.openFilesByWorktree ?? {})) {
      if (!owns(ownerKey)) {
        items.push(...unsavedDraftItems(files, ownerKey))
      }
    }
  }
  // The terminal gate proves exit before moves, so PTY bindings and shutdown markers can be dropped.
  for (const record of Object.values(session.sleepingAgentSessionsByPaneKey ?? {})) {
    const touchesSource =
      matches(record.worktreeId) ||
      (scope.targetId !== null && record.connectionId === scope.targetId)
    if (
      touchesSource &&
      !transferableSleepingAgentSession(record, session, scope, terminalTabIds) &&
      !retainedOrphanedSleepingAgentSession(record, scope, sourceTerminalTabIds)
    ) {
      items.push(
        `a ${record.agent} session saved in ${worktreeLabel(record.worktreeId)} that cannot resume on the server: resume it here and let it finish, or close its tab`
      )
    }
  }
  // Client-hosted pages stay behind; the server rebuilds presentation state.
  for (const [ownerKey, files] of Object.entries(session.openFilesByWorktree ?? {})) {
    if (owns(ownerKey)) {
      const hostBound = files.filter(
        (file) => file.externalSshTargetId !== undefined || Boolean(file.runtimeEnvironmentId)
      )
      items.push(
        ...unsavedDraftItems(hostBound, ownerKey),
        ...hostBound
          .filter((file) => file.dirtyDraftContent === undefined)
          .map((file) => `the editor tab for ${file.filePath}, which another host opened: close it`)
      )
    }
  }
  for (const [ownerKey, tabs] of Object.entries(session.unifiedTabs ?? {})) {
    if (owns(ownerKey)) {
      items.push(
        ...tabs
          .filter(
            (tab) =>
              tab.executionHostId !== undefined && !isTopodSourceTabHost(tab.executionHostId, scope)
          )
          .map(
            (tab) =>
              `the tab "${tab.customLabel ?? tab.label}" in ${worktreeLabel(ownerKey)}, which another host runs: close it`
          )
      )
    }
  }
  return items
}

const UNSAVED_DRAFT_PREFIX = 'unsaved changes to '

export function unsavedDraftItems(files: readonly PersistedOpenFile[], ownerKey: string): string[] {
  return files
    .filter((file) => file.dirtyDraftContent !== undefined)
    .map(
      (file) =>
        `${UNSAVED_DRAFT_PREFIX}${file.filePath} in ${worktreeLabel(ownerKey)}: save or discard them`
    )
}

export function isUnsavedDraftItem(item: string): boolean {
  return item.startsWith(UNSAVED_DRAFT_PREFIX)
}

export function worktreeLabel(ownerKey: string): string {
  const raw = unqualifyTopodMigrationOwnerKey(ownerKey)
  const separator = raw.indexOf('::')
  return separator === -1 ? raw : raw.slice(separator + 2)
}

export function projectDormantSessionFocus(
  source: WorkspaceSessionState,
  transferred: WorkspaceSessionState,
  scope: TopodMigrationSourceScope,
  terminalTabIds: ReadonlySet<string>
): void {
  // Carry host focus only for dormant entities already included in the session.
  if (topodMigrationOwnsRepoId(scope, source.activeRepoId)) {
    transferred.activeRepoId = source.activeRepoId
  }
  if (source.activeWorktreeId && topodMigrationOwnerMatchesScope(source.activeWorktreeId, scope)) {
    transferred.activeWorktreeId = unqualifyTopodMigrationOwnerKey(source.activeWorktreeId)
  }
  const activeWorkspaceKey =
    source.activeWorkspaceKey && topodMigrationOwnerMatchesScope(source.activeWorkspaceKey, scope)
      ? unqualifyTopodMigrationOwnerKey(source.activeWorkspaceKey)
      : null
  if (activeWorkspaceKey && isWorkspaceKey(activeWorkspaceKey)) {
    transferred.activeWorkspaceKey = activeWorkspaceKey
  }
  if (source.activeWorkspaceExecutionHostId === scope.hostId) {
    transferred.activeWorkspaceExecutionHostId = LOCAL_EXECUTION_HOST_ID
  }
  if (source.activeTabId && terminalTabIds.has(source.activeTabId)) {
    transferred.activeTabId = source.activeTabId
  }
}

/** Under main-owned layout, desktop focus lives on `local`, so SSH migrations read focus there. */
export function projectMainOwnedSshMigrationFocus(
  localSession: WorkspaceSessionState,
  fragment: WorkspaceSessionState,
  scope: TopodMigrationSourceScope,
  terminalTabIds: ReadonlySet<string>
): void {
  if (scope.hostId === LOCAL_EXECUTION_HOST_ID) {
    return
  }
  fragment.activeRepoId = null
  fragment.activeTabId = null
  delete fragment.activeWorkspaceExecutionHostId
  if (localSession.activeWorkspaceExecutionHostId === scope.hostId) {
    projectDormantSessionFocus(localSession, fragment, scope, terminalTabIds)
  }
}

/** Older builds stamped 'local' on tabs created in an SSH worktree; its owner key proves the host. */
export function isTopodSourceTabHost(
  executionHostId: string,
  scope: TopodMigrationSourceScope
): boolean {
  return executionHostId === scope.hostId || executionHostId === LOCAL_EXECUTION_HOST_ID
}

export function projectSessionToDestination(
  session: WorkspaceSessionState,
  scope: TopodMigrationSourceScope
): WorkspaceSessionState {
  const projected = structuredClone(session)
  for (const tabs of Object.values(projected.unifiedTabs ?? {})) {
    for (const tab of tabs) {
      if (tab.executionHostId === scope.hostId) {
        tab.executionHostId = LOCAL_EXECUTION_HOST_ID
      }
    }
  }
  return projected
}

export function transferableSleepingAgentSession(
  record: SleepingAgentSessionRecord,
  session: WorkspaceSessionState,
  scope: TopodMigrationSourceScope,
  terminalTabIds: ReadonlySet<string>
): boolean {
  return (
    sleepingAgentSessionMayLeave(record, scope) &&
    ((record.origin ?? 'worktree-sleep') === 'worktree-sleep' ||
      paneBelongsToTerminalLayout(record, session, terminalTabIds))
  )
}

/** Closed panes keep their resume evidence on the source; migrating must not resurrect their tabs. */
function retainedOrphanedSleepingAgentSession(
  record: SleepingAgentSessionRecord,
  scope: TopodMigrationSourceScope,
  sourceTerminalTabIds: ReadonlySet<string>
): boolean {
  const ownTab = record.tabId ?? record.paneKey.slice(0, record.paneKey.lastIndexOf(':'))
  return (
    sleepingAgentSessionMayLeave(record, scope) &&
    (record.origin === 'quit' || record.origin === 'live') &&
    paneBelongsToTabs(record.paneKey, new Set([ownTab])) &&
    !paneBelongsToTabs(record.paneKey, sourceTerminalTabIds)
  )
}

function sleepingAgentSessionMayLeave(
  record: SleepingAgentSessionRecord,
  scope: TopodMigrationSourceScope
): boolean {
  return (
    topodMigrationOwnerMatchesScope(record.worktreeId, scope) &&
    (record.connectionId == null || record.connectionId === scope.targetId) &&
    // Legacy worker fences remain authoritative even after removal from the current type.
    (!('automaticResumeBlockedBy' in record) || record.automaticResumeBlockedBy === undefined)
  )
}

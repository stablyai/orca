import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '#shared/workspace-session/workspace-session-state-types'
import { pruneLocalTerminalScrollbackBuffers } from '#shared/workspace-session/workspace-session-terminal-buffers'
import { normalizeBrowserHistoryEntries } from '#shared/workspace-session/workspace-session-browser-history'
import { normalizeWorkspaceDocHistoryEntries } from '#shared/workspace-session/workspace-doc-history'
import { buildActiveConnectionIdsAtShutdown } from './workspace-session-reconnect-targets'
import { buildEditorSessionData, buildTerminalSessionData } from './workspace-session'
import { buildSanitizedTabsByWorktree } from './workspace-session-sanitized-tabs'
import type { WorkspaceSessionSnapshot } from './workspace-session'
import {
  buildPersistedBrowserPagesByWorkspace,
  buildPersistedBrowserTabsByWorktree
} from './workspace-session-browser-tabs'
import { withoutHostBrowseTabs } from './workspace-session-host-browse-tabs'
import { withoutUnsavedBrowserTabs } from './workspace-session-staged-browser-tabs'
import { savedWorkspaceKey } from './workspace-session-view-routing'
import {
  buildPersistedUnifiedTabSessionData,
  type UnifiedTabSessionCache
} from './workspace-session-unified-tabs'
import { buildLastVisitedAtByWorktreeId } from './workspace-session-focus-recency'
import { assignSelectedEditorSessionFields } from './workspace-session-editor-filters'
import { buildSleepingAgentSessionData } from './workspace-session-sleeping-agents'

type SessionRelevantField = keyof WorkspaceSessionSnapshot

function hasAnyChangedField(
  changedFields: ReadonlySet<SessionRelevantField>,
  fields: readonly SessionRelevantField[]
): boolean {
  return fields.some((field) => changedFields.has(field))
}

function buildPrunedTerminalScrollback(
  snapshot: WorkspaceSessionSnapshot
): Pick<WorkspaceSessionState, 'terminalLayoutsByTabId' | 'localOnlyScrollbackByTabId'> {
  const pruned = pruneLocalTerminalScrollbackBuffers(
    {
      activeRepoId: snapshot.activeRepoId,
      activeWorktreeId: snapshot.activeWorktreeId,
      activeTabId: snapshot.activeTabId,
      tabsByWorktree: snapshot.tabsByWorktree,
      terminalLayoutsByTabId: snapshot.terminalLayoutsByTabId,
      localOnlyScrollbackByTabId: snapshot.localOnlyScrollbackByTabId
    },
    snapshot.repos
  )
  return {
    terminalLayoutsByTabId: pruned.terminalLayoutsByTabId,
    // Why `{}` and not undefined: a patch assigns the key, so an emptied map must be written as empty.
    localOnlyScrollbackByTabId: pruned.localOnlyScrollbackByTabId ?? {}
  }
}

export function buildWorkspaceSessionPatch(
  fullSnapshot: WorkspaceSessionSnapshot,
  changedFields: Iterable<SessionRelevantField>,
  unifiedTabSessionCache?: UnifiedTabSessionCache
): WorkspaceSessionPatch {
  const snapshot = withoutHostBrowseTabs(withoutUnsavedBrowserTabs(fullSnapshot))
  const changed = new Set(changedFields)
  const patch: WorkspaceSessionPatch = {}

  if (changed.has('activeRepoId')) {
    patch.activeRepoId = snapshot.activeRepoId
  }
  if (changed.has('activeWorktreeId')) {
    patch.activeWorktreeId = snapshot.activeWorktreeId
  }
  // Why: without these the debounced writer kept the first focus's key and host forever.
  if (changed.has('activeWorkspaceKey')) {
    patch.activeWorkspaceKey = savedWorkspaceKey(snapshot.activeWorkspaceKey)
  }
  if (changed.has('activeWorkspaceExecutionHostId')) {
    patch.activeWorkspaceExecutionHostId = snapshot.activeWorkspaceExecutionHostId ?? null
  }
  if (changed.has('activeTabId')) {
    patch.activeTabId = snapshot.activeTabId
  }
  if (changed.has('tabsByWorktree')) {
    patch.tabsByWorktree = buildSanitizedTabsByWorktree(snapshot.tabsByWorktree)
  }
  const scrollbackHomesChanged = hasAnyChangedField(changed, [
    'terminalLayoutsByTabId',
    'localOnlyScrollbackByTabId',
    'tabsByWorktree',
    'repos'
  ] as const)
  if (scrollbackHomesChanged) {
    const pruned = buildPrunedTerminalScrollback(snapshot)
    if (
      hasAnyChangedField(changed, ['terminalLayoutsByTabId', 'tabsByWorktree', 'repos'] as const)
    ) {
      patch.terminalLayoutsByTabId = pruned.terminalLayoutsByTabId
    }
    if (
      hasAnyChangedField(changed, [
        'localOnlyScrollbackByTabId',
        'tabsByWorktree',
        'repos'
      ] as const)
    ) {
      patch.localOnlyScrollbackByTabId = pruned.localOnlyScrollbackByTabId
    }
  }
  if (changed.has('activeTabIdByWorktree')) {
    patch.activeTabIdByWorktree = snapshot.activeTabIdByWorktree
  }
  if (
    hasAnyChangedField(changed, [
      'tabsByWorktree',
      'ptyIdsByTabId',
      'lastKnownRelayPtyIdByTabId',
      'pendingReconnectPtyIdByTabId',
      'deferredSshSessionIdsByTabId',
      'repos',
      'worktreesByRepo'
    ] as const)
  ) {
    const terminalSessionData = buildTerminalSessionData(snapshot)
    Object.assign(patch, terminalSessionData)
    // Persist recomputed reconnect targets with remote-session IDs so crash between patches cannot leave closed targets or omit surviving sessions.
    patch.activeConnectionIdsAtShutdown = buildActiveConnectionIdsAtShutdown(
      snapshot,
      terminalSessionData.remoteSessionIdsByTabId ?? null
    )
  } else if (changed.has('sshConnectionStates')) {
    patch.activeConnectionIdsAtShutdown = buildActiveConnectionIdsAtShutdown(
      snapshot,
      buildTerminalSessionData(snapshot).remoteSessionIdsByTabId ?? null
    )
  }
  const editorFields = [
    'openFiles',
    'editorDrafts',
    'markdownFrontmatterVisible',
    'activeFileIdByWorktree',
    'activeTabTypeByWorktree',
    'strandedEditorDrafts'
  ] as const
  if (hasAnyChangedField(changed, editorFields)) {
    const editorData = buildEditorSessionData(
      snapshot.openFiles,
      snapshot.editorDrafts,
      snapshot.markdownFrontmatterVisible,
      snapshot.activeFileIdByWorktree,
      snapshot.activeTabTypeByWorktree,
      snapshot.strandedEditorDrafts
    )

    const [fOpen, fDrafts, fFrontmatter, fActiveFile, fActiveType, fStranded] = editorFields
    const openFilesChanged = changed.has(fOpen)
    const activeFileChanged = changed.has(fActiveFile)
    const openFilesByWorktree = openFilesChanged || changed.has(fDrafts) || changed.has(fStranded)
    const activeFileIdByWorktree = openFilesChanged || activeFileChanged
    const activeTabTypeByWorktree =
      openFilesChanged || activeFileChanged || changed.has(fActiveType)
    const markdownFrontmatterVisible = openFilesChanged || changed.has(fFrontmatter)
    assignSelectedEditorSessionFields(patch, editorData, {
      openFilesByWorktree,
      activeFileIdByWorktree,
      activeTabTypeByWorktree,
      markdownFrontmatterVisible
    })
  }
  // Staged-browser filtering depends on handles; clearing staged status changes persisted rows even when browser/tab objects are unchanged.
  const stagedVisibilityChanged = changed.has('remoteBrowserPageHandlesByPageId')
  if (stagedVisibilityChanged || changed.has('browserTabsByWorktree')) {
    patch.browserTabsByWorktree = buildPersistedBrowserTabsByWorktree(
      snapshot.browserTabsByWorktree
    )
  }
  if (
    stagedVisibilityChanged ||
    changed.has('browserPagesByWorkspace') ||
    changed.has('browserAnnotationsByPageId')
  ) {
    patch.browserPagesByWorkspace = buildPersistedBrowserPagesByWorkspace(
      snapshot.browserPagesByWorkspace,
      snapshot.remoteBrowserPageHandlesByPageId,
      snapshot.browserAnnotationsByPageId
    )
  }
  if (stagedVisibilityChanged || changed.has('activeBrowserTabIdByWorktree')) {
    patch.activeBrowserTabIdByWorktree = snapshot.activeBrowserTabIdByWorktree
  }
  if (changed.has('browserUrlHistory')) {
    patch.browserUrlHistory = normalizeBrowserHistoryEntries(snapshot.browserUrlHistory)
  }
  if (changed.has('workspaceDocHistory')) {
    patch.workspaceDocHistory = normalizeWorkspaceDocHistoryEntries(snapshot.workspaceDocHistory)
  }
  if (changed.has('clientHostedBrowserCloseIntentsByEnvironment')) {
    patch.clientHostedBrowserCloseIntentsByEnvironment =
      snapshot.clientHostedBrowserCloseIntentsByEnvironment
  }
  if (changed.has('pairedTerminalTabCloseIntentsByEnvironment')) {
    patch.pairedTerminalTabCloseIntentsByEnvironment =
      snapshot.pairedTerminalTabCloseIntentsByEnvironment
  }
  // A Host file reopened for editing starts being saved while its tab object stays the same.
  const lastSavedFiles = unifiedTabSessionCache?.placementFiles
  const lastSavedIds =
    lastSavedFiles && lastSavedFiles !== snapshot.openFiles
      ? new Set(lastSavedFiles.map((file) => file.id))
      : undefined
  const startsSavingFile =
    !!lastSavedIds && snapshot.openFiles.some((file) => !lastSavedIds.has(file.id))
  if (
    stagedVisibilityChanged ||
    startsSavingFile ||
    hasAnyChangedField(changed, [
      'activeGroupIdByWorktree',
      'groupsByWorktree',
      'layoutByWorktree',
      'unifiedTabsByWorktree'
    ] as const)
  ) {
    Object.assign(patch, buildPersistedUnifiedTabSessionData(snapshot, unifiedTabSessionCache))
    if (unifiedTabSessionCache) {
      unifiedTabSessionCache.browserPages = fullSnapshot.browserPagesByWorkspace
      unifiedTabSessionCache.browserHandles = fullSnapshot.remoteBrowserPageHandlesByPageId
    }
  }
  if (changed.has('lastVisitedAtByWorktreeId')) {
    patch.lastVisitedAtByWorktreeId = buildLastVisitedAtByWorktreeId(snapshot)
  }
  if (changed.has('defaultTerminalTabsAppliedByWorktreeId')) {
    patch.defaultTerminalTabsAppliedByWorktreeId =
      snapshot.defaultTerminalTabsAppliedByWorktreeId &&
      Object.keys(snapshot.defaultTerminalTabsAppliedByWorktreeId).length > 0
        ? snapshot.defaultTerminalTabsAppliedByWorktreeId
        : undefined
  }
  if (changed.has('sleepingAgentSessionsByPaneKey')) {
    // Why `{}`: the host split drops undefined, so clearing the last record never reached disk.
    patch.sleepingAgentSessionsByPaneKey =
      buildSleepingAgentSessionData(snapshot).sleepingAgentSessionsByPaneKey ?? {}
  }

  return patch
}

import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { normalizeBrowserHistoryEntries } from '../../../../../shared/workspace-session/workspace-session-browser-history'
import { normalizeWorkspaceDocHistoryEntries } from '../../../../../shared/workspace-session/workspace-doc-history'
import { isPersonWorkspaceKey } from '../../../../../shared/workspace/identity/person-workspace-key'
import {
  isTeammateViewHostId,
  isTeammateViewOwner
} from '../../../../../shared/workspace/identity/teammate-view-owner-name'
import { collectTeammateViewTabIds } from '../../../../../shared/workspace-session/strip-teammate-view-session-entries'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { SessionRelevantField, WorkspaceSessionSnapshot } from './workspace-session'
import { savedWorkspaceKey } from './workspace-session-view-routing'
import {
  ACTIVE_BROWSER_TAB_KEYED_FIELD,
  ACTIVE_TAB_KEYED_FIELD,
  DEFAULT_TABS_APPLIED_KEYED_FIELD,
  LAST_VISITED_KEYED_FIELD
} from './workspace-session-keyed-scopes'

export function hasEditOpenFile(
  openFiles: readonly OpenFile[],
  worktreeId: string,
  fileId: string | null | undefined
): boolean {
  if (!fileId) {
    return false
  }
  return openFiles.some(
    (file) => file.mode === 'edit' && file.worktreeId === worktreeId && file.id === fileId
  )
}

export function isBrowserWorkspaceStaged(
  snapshot: WorkspaceSessionSnapshot,
  browserWorkspaceId: string | null | undefined
): boolean {
  if (!browserWorkspaceId) {
    return false
  }
  const handles = snapshot.remoteBrowserPageHandlesByPageId
  if (!handles) {
    return false
  }
  const pages = snapshot.browserPagesByWorkspace[browserWorkspaceId]
  return Boolean(pages?.some((page) => handles[page.id]?.staged === true))
}

export function directWorktreeRecordOf(
  snapshot: WorkspaceSessionSnapshot,
  field: SessionRelevantField
): Readonly<Record<string, unknown>> | null {
  if (field === LAST_VISITED_KEYED_FIELD) {
    return snapshot.lastVisitedAtByWorktreeId
  }
  if (field === ACTIVE_TAB_KEYED_FIELD) {
    return snapshot.activeTabIdByWorktree
  }
  if (field === ACTIVE_BROWSER_TAB_KEYED_FIELD) {
    return snapshot.activeBrowserTabIdByWorktree
  }
  if (field === DEFAULT_TABS_APPLIED_KEYED_FIELD) {
    return snapshot.defaultTerminalTabsAppliedByWorktreeId
  }
  return null
}

/** Fast O(1) guard confirming no teammate-view routing rewrite applies to these global fields. */
export function isSafeGlobalFocusState(
  snapshot: WorkspaceSessionSnapshot,
  globalFields: WorkspaceSessionPatch
): boolean {
  if (
    isPersonWorkspaceKey(snapshot.activeWorktreeId) ||
    isPersonWorkspaceKey(snapshot.activeWorkspaceKey) ||
    isTeammateViewHostId(snapshot.activeWorkspaceExecutionHostId)
  ) {
    return false
  }
  const activeTabId = globalFields.activeTabId
  if (activeTabId) {
    const wt = snapshot.activeWorktreeId
    if (!wt) {
      return false
    }
    const terminalTabs = snapshot.tabsByWorktree[wt]
    const foundInTerminal = terminalTabs?.some((tab) => tab.id === activeTabId)
    if (foundInTerminal) {
      if (collectTeammateViewTabIds({ tabsByWorktree: { [wt]: terminalTabs } }).size > 0) {
        return false
      }
    } else if (
      !snapshot.unifiedTabsByWorktree[wt]?.some(
        (tab) => tab.id === activeTabId || tab.entityId === activeTabId
      )
    ) {
      return false
    }
  }
  if (
    globalFields.workspaceDocHistory?.some((entry) =>
      isPersonWorkspaceKey(entry.docLocation.worktreeId)
    )
  ) {
    return false
  }
  if (
    globalFields.clientHostedBrowserCloseIntentsByEnvironment &&
    Object.keys(globalFields.clientHostedBrowserCloseIntentsByEnvironment).some(isTeammateViewOwner)
  ) {
    return false
  }
  if (
    globalFields.pairedTerminalTabCloseIntentsByEnvironment &&
    Object.keys(globalFields.pairedTerminalTabCloseIntentsByEnvironment).some(isTeammateViewOwner)
  ) {
    return false
  }
  return true
}

export function assignKeyedGlobalField(
  snapshot: WorkspaceSessionSnapshot,
  field: SessionRelevantField,
  target: WorkspaceSessionPatch
): void {
  if (field === 'activeRepoId') {
    target.activeRepoId = snapshot.activeRepoId
  } else if (field === 'activeWorktreeId') {
    target.activeWorktreeId = snapshot.activeWorktreeId
  } else if (field === 'activeWorkspaceKey') {
    target.activeWorkspaceKey = savedWorkspaceKey(snapshot.activeWorkspaceKey)
  } else if (field === 'activeWorkspaceExecutionHostId') {
    target.activeWorkspaceExecutionHostId = snapshot.activeWorkspaceExecutionHostId ?? null
  } else if (field === 'activeTabId') {
    target.activeTabId = snapshot.activeTabId
  } else if (field === 'browserUrlHistory') {
    target.browserUrlHistory = normalizeBrowserHistoryEntries(snapshot.browserUrlHistory)
  } else if (field === 'workspaceDocHistory') {
    target.workspaceDocHistory = normalizeWorkspaceDocHistoryEntries(snapshot.workspaceDocHistory)
  } else if (field === 'clientHostedBrowserCloseIntentsByEnvironment') {
    target.clientHostedBrowserCloseIntentsByEnvironment =
      snapshot.clientHostedBrowserCloseIntentsByEnvironment
  } else if (field === 'pairedTerminalTabCloseIntentsByEnvironment') {
    target.pairedTerminalTabCloseIntentsByEnvironment =
      snapshot.pairedTerminalTabCloseIntentsByEnvironment
  }
}

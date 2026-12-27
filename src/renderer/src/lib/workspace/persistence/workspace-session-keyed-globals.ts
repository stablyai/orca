import type { OpenFile } from '@/store/slices/editor/types/open-file'
import { isMarkdownPreviewFileId } from '../../../../../shared/workspace-layout/editor-tabs/markdown-preview-file-id'
import { normalizeBrowserHistoryEntries } from '../../../../../shared/workspace-session/workspace-session-browser-history'
import { normalizeWorkspaceDocHistoryEntries } from '../../../../../shared/workspace-session/workspace-doc-history'
import { hasTeammateViewGlobalPatchEntries } from '../../../../../shared/workspace-session/strip-teammate-view-session-entries'
import type { WorkspaceSessionPatch } from '../../../../../shared/workspace-session/workspace-session-state-types'
import type { SessionRelevantField, WorkspaceSessionSnapshot } from './workspace-session'
import { isHostBrowseFile } from './workspace-session-host-browse-tabs'
import { savedWorkspaceKey } from './workspace-session-view-routing'
import {
  ACTIVE_BROWSER_TAB_KEYED_FIELD,
  ACTIVE_EXECUTION_HOST_KEYED_FIELD,
  ACTIVE_GLOBAL_TAB_KEYED_FIELD,
  ACTIVE_REPO_KEYED_FIELD,
  ACTIVE_TAB_KEYED_FIELD,
  ACTIVE_WORKSPACE_KEYED_FIELD,
  ACTIVE_WORKTREE_KEYED_FIELD,
  BROWSER_CLOSE_INTENTS_KEYED_FIELD,
  BROWSER_HISTORY_KEYED_FIELD,
  DEFAULT_TABS_APPLIED_KEYED_FIELD,
  LAST_VISITED_KEYED_FIELD,
  TERMINAL_CLOSE_INTENTS_KEYED_FIELD,
  WORKSPACE_DOC_HISTORY_KEYED_FIELD
} from './workspace-session-keyed-scopes'

export function hasRestorableOpenFile(
  openFiles: readonly OpenFile[],
  worktreeId: string,
  fileId: string | null | undefined
): boolean {
  if (!fileId) {
    return false
  }
  // A preview's saved tab brings its file back, with main's first frame.
  if (isMarkdownPreviewFileId(fileId)) {
    // Why: a Host file's preview tab is session-only, so nothing would bring it back.
    return !isHostBrowseFile(openFiles, fileId)
  }
  return openFiles.some(
    (file) =>
      file.mode === 'edit' &&
      file.hostBrowse !== true &&
      file.worktreeId === worktreeId &&
      file.id === fileId
  )
}

/** One tab's answer to what `withoutUnsavedBrowserTabs` drops from a whole save. */
export function isUnsavedBrowserTab(
  snapshot: WorkspaceSessionSnapshot,
  worktreeId: string,
  browserWorkspaceId: string
): boolean {
  if (
    snapshot.browserTabsByWorktree[worktreeId]?.some(
      (tab) => tab.id === browserWorkspaceId && tab.isPairedDesktopPage
    )
  ) {
    return true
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
  const wt = snapshot.activeWorktreeId
  const terminalTabs = wt ? snapshot.tabsByWorktree[wt] : undefined
  if (hasTeammateViewGlobalPatchEntries(snapshot, globalFields, terminalTabs)) {
    return false
  }
  const activeTabId = globalFields.activeTabId
  if (activeTabId) {
    if (!wt) {
      return false
    }
    const foundInTerminal = terminalTabs?.some((tab) => tab.id === activeTabId)
    if (
      !foundInTerminal &&
      !snapshot.unifiedTabsByWorktree[wt]?.some(
        (tab) => tab.id === activeTabId || tab.entityId === activeTabId
      )
    ) {
      return false
    }
  }
  return true
}

export function assignKeyedGlobalField(
  snapshot: WorkspaceSessionSnapshot,
  field: SessionRelevantField,
  target: WorkspaceSessionPatch
): void {
  if (field === ACTIVE_REPO_KEYED_FIELD) {
    Reflect.set(target, field, snapshot.activeRepoId)
  } else if (field === ACTIVE_WORKTREE_KEYED_FIELD) {
    Reflect.set(target, field, snapshot.activeWorktreeId)
  } else if (field === ACTIVE_WORKSPACE_KEYED_FIELD) {
    Reflect.set(target, field, savedWorkspaceKey(snapshot.activeWorkspaceKey))
  } else if (field === ACTIVE_EXECUTION_HOST_KEYED_FIELD) {
    Reflect.set(target, field, snapshot.activeWorkspaceExecutionHostId ?? null)
  } else if (field === ACTIVE_GLOBAL_TAB_KEYED_FIELD) {
    Reflect.set(target, field, snapshot.activeTabId)
  } else if (field === BROWSER_HISTORY_KEYED_FIELD) {
    Reflect.set(target, field, normalizeBrowserHistoryEntries(snapshot.browserUrlHistory))
  } else if (field === WORKSPACE_DOC_HISTORY_KEYED_FIELD) {
    Reflect.set(target, field, normalizeWorkspaceDocHistoryEntries(snapshot.workspaceDocHistory))
  } else if (field === BROWSER_CLOSE_INTENTS_KEYED_FIELD) {
    Reflect.set(target, field, snapshot.clientHostedBrowserCloseIntentsByEnvironment)
  } else if (field === TERMINAL_CLOSE_INTENTS_KEYED_FIELD) {
    Reflect.set(target, field, snapshot.pairedTerminalTabCloseIntentsByEnvironment)
  }
}

import {
  retireMobileSessionTabSelection,
  resolveMobileSessionActiveTab
} from '../layout/mobile-session-tab-selection'
import { withSavedActiveSessionTab } from '../layout/saved-active-session-tab'
/** Headless hosts project/retire persisted editors themselves; paired desktops mirror them without a publishing renderer. */
import type {
  RuntimeMobileSessionFileTab,
  RuntimeMobileSessionMarkdownTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { RuntimeMobileSessionTabsSnapshot } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import { holdsUnsavedText } from '../../../../shared/workspace-session/repeated-editor-files'
import { editorRowHost } from '../../../../shared/workspace-session/session-tab-file-host'
import { editorTabFileName } from '../../../../shared/workspace-layout/editor-tabs/editor-tab-file-name'
import {
  editorTabFile,
  editorTabNamesFile,
  hasOtherEditorView,
  sameEditorFile
} from '../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../../shared/workspace-session/workspace-session-state-types'

export type HeadlessEditorTab = RuntimeMobileSessionMarkdownTab | RuntimeMobileSessionFileTab

function editorWorkspace(session: WorkspaceSessionState, worktreeId: string) {
  return {
    worktreeId,
    tabs: session.unifiedTabs?.[worktreeId] ?? [],
    editorFiles: session.openFilesByWorktree?.[worktreeId]
  }
}

function editorUnifiedTab(
  session: WorkspaceSessionState,
  worktreeId: string,
  file: PersistedOpenFile
): Tab | undefined {
  const workspace = editorWorkspace(session, worktreeId)
  return workspace.tabs.find(
    (tab) => tab.contentType === 'editor' && editorTabNamesFile(workspace, tab.entityId, file)
  )
}

function listedTabId(unifiedTab: Tab | undefined, file: PersistedOpenFile): string {
  return unifiedTab?.id ?? file.filePath
}

function editorTab(
  session: WorkspaceSessionState,
  worktreeId: string,
  file: PersistedOpenFile
): HeadlessEditorTab {
  const unifiedTab = editorUnifiedTab(session, worktreeId, file)
  const activeFileId = session.activeFileIdByWorktree?.[worktreeId]
  const common = {
    id: listedTabId(unifiedTab, file),
    title: editorTabFileName(file.relativePath, file.filePath) || 'File',
    filePath: file.filePath,
    relativePath: file.relativePath,
    isDirty: holdsUnsavedText(file),
    isActive:
      session.activeTabTypeByWorktree?.[worktreeId] === 'editor' &&
      !!activeFileId &&
      editorTabNamesFile(editorWorkspace(session, worktreeId), activeFileId, file),
    color: unifiedTab?.color ?? null,
    isPinned: unifiedTab?.isPinned === true,
    ...editorRowHost(file)
  }
  if (file.language === 'markdown') {
    return {
      ...common,
      type: 'markdown',
      language: 'markdown',
      mode: 'edit',
      sourceFileId: file.filePath,
      sourceFilePath: file.filePath,
      sourceRelativePath: file.relativePath,
      ...(file.isUntitled === true ? { isUntitled: true as const } : {}),
      documentVersion: `file:${file.filePath}`
    }
  }
  return { ...common, type: 'file', language: file.language, mode: 'edit' }
}

export const HEADLESS_EDITOR_UNSAVED_DRAFT_ERROR = 'editor_tab_has_unsaved_draft'

export function buildHeadlessMobileSessionEditorTabs(
  worktreeId: string,
  session: WorkspaceSessionState
): HeadlessEditorTab[] {
  // A row mirrored from a paired host is that host's to publish, as in the window's publication.
  return (session.openFilesByWorktree?.[worktreeId] ?? [])
    .filter((file) => file.mirroredFromRuntimeSession !== true)
    .map((file) => editorTab(session, worktreeId, file))
}

/** Resolve by listed id: multiple owners can hold the same path. */
export function findListedEditorFile(
  files: readonly PersistedOpenFile[],
  session: WorkspaceSessionState,
  worktreeId: string,
  tab: Pick<HeadlessEditorTab, 'id' | 'filePath'>
): PersistedOpenFile | undefined {
  const samePath = files.filter((candidate) => candidate.filePath === tab.filePath)
  // Ambiguous path fallback could retire another owner's record.
  return samePath.length < 2
    ? samePath[0]
    : samePath.find(
        (candidate) =>
          listedTabId(editorUnifiedTab(session, worktreeId, candidate), candidate) === tab.id
      )
}

export function retireHeadlessEditorTab(
  session: WorkspaceSessionState,
  worktreeId: string,
  tab: Pick<HeadlessEditorTab, 'id' | 'filePath'>,
  force = false
): WorkspaceSessionState | null {
  const workspace = editorWorkspace(session, worktreeId)
  const files = workspace.editorFiles ?? []
  const exactTab = workspace.tabs.find((entry) => entry.id === tab.id)
  let file: PersistedOpenFile | undefined
  if (exactTab) {
    if (exactTab.contentType !== 'editor') {
      return null
    }
    const resolved = editorTabFile(workspace, exactTab.entityId)
    file =
      resolved?.mirroredFromRuntimeSession !== true && resolved?.filePath === tab.filePath
        ? resolved
        : undefined
  } else {
    const tabless = files.filter(
      (candidate) =>
        candidate.mirroredFromRuntimeSession !== true &&
        candidate.filePath === tab.filePath &&
        candidate.filePath === tab.id &&
        !editorUnifiedTab(session, worktreeId, candidate)
    )
    file = tabless.length === 1 ? tabless[0] : undefined
  }
  if (!file) {
    return null
  }
  const hasOtherView =
    exactTab !== undefined && hasOtherEditorView(workspace, exactTab.id, exactTab.entityId)
  // No window here can prompt to save, and the draft lives nowhere else.
  if (!hasOtherView && holdsUnsavedText(file) && !force) {
    throw new Error(HEADLESS_EDITOR_UNSAVED_DRAFT_ERROR)
  }
  const unifiedTabId = exactTab?.id ?? tab.id
  const withoutTab = (ids: readonly string[] | undefined): string[] | undefined =>
    ids?.filter((id) => id !== unifiedTabId)
  const groups = (session.tabGroups?.[worktreeId] ?? []).map((group) => ({
    ...group,
    activeTabId: group.activeTabId === unifiedTabId ? null : group.activeTabId,
    tabOrder: withoutTab(group.tabOrder) ?? [],
    ...(group.recentTabIds ? { recentTabIds: withoutTab(group.recentTabIds) } : {})
  }))
  const activeFileId = session.activeFileIdByWorktree?.[worktreeId]
  const wasActiveFile =
    !hasOtherView && !!activeFileId && editorTabNamesFile(workspace, activeFileId, file)
  return {
    ...session,
    ...(hasOtherView
      ? {}
      : {
          openFilesByWorktree: {
            ...session.openFilesByWorktree,
            [worktreeId]: files.filter((candidate) => !sameEditorFile(candidate, file))
          }
        }),
    unifiedTabs: {
      ...session.unifiedTabs,
      [worktreeId]: workspace.tabs.filter((candidate) => candidate.id !== unifiedTabId)
    },
    ...(session.tabGroups ? { tabGroups: { ...session.tabGroups, [worktreeId]: groups } } : {}),
    ...(wasActiveFile
      ? { activeFileIdByWorktree: { ...session.activeFileIdByWorktree, [worktreeId]: null } }
      : {}),
    ...(session.activeTabIdByWorktree?.[worktreeId] === unifiedTabId
      ? { activeTabIdByWorktree: { ...session.activeTabIdByWorktree, [worktreeId]: null } }
      : {})
  }
}

export type HeadlessEditorRetirementHost = {
  getWorkspaceSessionForWorktree(worktreeId: string): WorkspaceSessionState | null | undefined
  setWorkspaceSessionForWorktree(worktreeId: string, session: WorkspaceSessionState): void
  hydrateHeadlessMobileSessionTabsFromWorkspaceSession(
    worktreeId: string,
    options: { force: true }
  ): unknown
  notifyMobileSessionTabsChanged(worktreeId: string): void
  mobileSessionTabsByWorktree: Map<string, RuntimeMobileSessionTabsSnapshot>
  storeMobileSessionSnapshot(worktreeId: string, snapshot: RuntimeMobileSessionTabsSnapshot): void
}

export function retireHeadlessMobileSessionEditorTab(
  host: HeadlessEditorRetirementHost,
  worktreeId: string,
  tab: { id: string; type: string; filePath?: string },
  force = false
): boolean {
  const session = host.getWorkspaceSessionForWorktree(worktreeId)
  const next =
    session && (tab.type === 'markdown' || tab.type === 'file') && tab.filePath
      ? retireHeadlessEditorTab(session, worktreeId, { id: tab.id, filePath: tab.filePath }, force)
      : null
  if (!next) {
    return false
  }
  const existing = host.mobileSessionTabsByWorktree.get(worktreeId)
  let saved = next
  if (existing) {
    const retired = retireMobileSessionTabSelection(
      { ...existing, snapshotVersion: existing.snapshotVersion + 1 },
      existing.tabs.filter((candidate) => candidate.id !== tab.id),
      new Set([tab.id])
    )
    if (resolveMobileSessionActiveTab(existing, existing.tabs)?.id === tab.id) {
      const picked = withSavedActiveSessionTab(
        next,
        worktreeId,
        resolveMobileSessionActiveTab(retired, retired.tabs)
      )
      const group = picked.tabGroups?.[worktreeId]?.find(
        (candidate) => candidate.id === picked.activeGroupIdByWorktree?.[worktreeId]
      )
      if (picked !== next && group) {
        saved = {
          ...picked,
          activeTabIdByWorktree: {
            ...picked.activeTabIdByWorktree,
            [worktreeId]: group.activeTabId
          }
        }
      }
    }
    host.storeMobileSessionSnapshot(worktreeId, retired)
  }
  host.setWorkspaceSessionForWorktree(worktreeId, saved)
  host.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, { force: true })
  host.notifyMobileSessionTabsChanged(worktreeId)
  return true
}

import type { EditorCloseConsent } from '#shared/workspace-layout/client-views/editor-close-consent'
import {
  retireMobileSessionTabSelection,
  resolveMobileSessionActiveTab
} from '../layout/mobile-session-tab-selection'
/** Headless hosts project/retire persisted editors themselves; paired desktops mirror them without a publishing renderer. */
import type {
  RuntimeMobileSessionFileTab,
  RuntimeMobileSessionMarkdownTab
} from '../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { Tab } from '../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  EDITOR_TAB_UNSAVED_DRAFT_ERROR,
  SESSION_TAB_CLOSE_PINNED_ERROR
} from '#shared/workspace-layout/client-views/session-tab-close'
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
import type { SavedSessions } from '../../workspaces/session-hosts/saved-sessions-contract'
import type { SessionTabLists } from '../publication/session-tab-lists-contract'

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

export const HEADLESS_EDITOR_UNSAVED_DRAFT_ERROR = EDITOR_TAB_UNSAVED_DRAFT_ERROR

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
  consent: EditorCloseConsent = {}
): WorkspaceSessionState | null {
  const workspace = editorWorkspace(session, worktreeId)
  const files = workspace.editorFiles ?? []
  const exactTab = workspace.tabs.find((entry) => entry.id === tab.id)
  let file: PersistedOpenFile | undefined
  if (exactTab) {
    if (exactTab.contentType !== 'editor') {
      return null
    }
    if (exactTab.isPinned && !consent.pinConfirmed) {
      throw new Error(SESSION_TAB_CLOSE_PINNED_ERROR)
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
  if (!hasOtherView && holdsUnsavedText(file) && !consent.discardUnsavedDraft) {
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
  sessions: Pick<SavedSessions, 'getWorkspaceSessionForWorktree' | 'setWorkspaceSessionForWorktree'>
  tabs: Pick<
    SessionTabLists,
    | 'hydrateHeadlessMobileSessionTabsFromWorkspaceSession'
    | 'mobileSessionTabsByWorktree'
    | 'notifyMobileSessionTabsChanged'
    | 'storeMobileSessionSnapshot'
  >
}

export function retireHeadlessMobileSessionEditorTab(
  { sessions, tabs }: HeadlessEditorRetirementHost,
  worktreeId: string,
  tab: { id: string; type: string; filePath?: string },
  consent: EditorCloseConsent = {}
): boolean {
  const session = sessions.getWorkspaceSessionForWorktree(worktreeId)
  const next =
    session && (tab.type === 'markdown' || tab.type === 'file') && tab.filePath
      ? retireHeadlessEditorTab(
          session,
          worktreeId,
          { id: tab.id, filePath: tab.filePath },
          consent
        )
      : null
  if (!next) {
    return false
  }
  const existing = tabs.mobileSessionTabsByWorktree.get(worktreeId)
  let saved = next
  if (existing) {
    const retired = retireMobileSessionTabSelection(
      { ...existing, snapshotVersion: existing.snapshotVersion + 1 },
      existing.tabs.filter((candidate) => candidate.id !== tab.id),
      new Set([tab.id])
    )
    const active = resolveMobileSessionActiveTab(retired, retired.tabs)
    const entries = next.unifiedTabs?.[worktreeId] ?? []
    const savedId =
      active?.type === 'terminal'
        ? active.parentTabId
        : active?.type === 'agent-session'
          ? entries.find(
              (entry) =>
                entry.contentType === 'agent-session' && entry.entityId === active.sessionId
            )?.id
          : active?.type === 'browser'
            ? entries.find(
                (entry) =>
                  entry.contentType === 'browser' && entry.entityId === active.browserWorkspaceId
              )?.id
            : active?.id
    const owner = savedId
      ? next.tabGroups?.[worktreeId]?.find((group) => group.tabOrder.includes(savedId))
      : undefined
    if (owner && savedId && resolveMobileSessionActiveTab(existing, existing.tabs)?.id === tab.id) {
      saved = {
        ...next,
        tabGroups: {
          ...next.tabGroups,
          [worktreeId]: next.tabGroups![worktreeId]!.map((group) =>
            group === owner ? { ...group, activeTabId: savedId } : group
          )
        },
        activeGroupIdByWorktree: { ...next.activeGroupIdByWorktree, [worktreeId]: owner.id },
        activeTabIdByWorktree: { ...next.activeTabIdByWorktree, [worktreeId]: savedId }
      }
    }
    tabs.storeMobileSessionSnapshot(worktreeId, retired)
  }
  sessions.setWorkspaceSessionForWorktree(worktreeId, saved)
  tabs.hydrateHeadlessMobileSessionTabsFromWorkspaceSession(worktreeId, { force: true })
  tabs.notifyMobileSessionTabsChanged(worktreeId)
  return true
}

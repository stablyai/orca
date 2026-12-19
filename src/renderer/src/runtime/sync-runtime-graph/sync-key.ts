import { getSystemPrefersDark } from '@/lib/terminal/appearance/terminal-theme'
import {
  EMPTY_ACTIVE_BROWSER_TAB_ID_BY_WORKTREE,
  EMPTY_BROWSER_PAGES_BY_WORKSPACE,
  EMPTY_BROWSER_TABS_BY_WORKTREE,
  EMPTY_LAYOUT_BY_WORKTREE
} from './graph-state'
import {
  buildRuntimeMobileBrowserProjection,
  buildRuntimeMobileEditorDraftsProjection,
  buildRuntimeMobileOpenFilesProjection,
  getBrowserPagesByWorkspace,
  getBrowserTabsByWorktree
} from './sync-projections'
import {
  buildRuntimeMobileTabsProjection,
  buildRuntimeMobileUnifiedTabsProjection
} from './mobile-tabs-projection'
import { resolveMobileTerminalTheme } from '../../../../shared/terminal-themes/mobile-terminal-theme'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import type { AppState } from '@/store/types'
import type { RuntimeMobileSessionSyncKey } from './types'
import { browserPageReferenceHandleRecordsEqual } from './mobile-session-browser-handles'

function getTerminalThemeSystemPrefersDark(
  state: Pick<AppState, 'settings'>,
  systemPrefersDark: boolean | null | undefined
): boolean | null {
  return state.settings?.theme === 'system' ? (systemPrefersDark ?? null) : null
}

export function canSkipRuntimeMobileSessionSyncKeyBuild(
  state: AppState,
  previousState: AppState,
  systemPrefersDark?: boolean,
  previousSystemPrefersDark: boolean | null | undefined = systemPrefersDark
): boolean {
  const currentThemePreference = getTerminalThemeSystemPrefersDark(state, systemPrefersDark)
  const previousThemePreference = getTerminalThemeSystemPrefersDark(
    previousState,
    previousSystemPrefersDark
  )
  return (
    currentThemePreference === previousThemePreference &&
    state.tabsByWorktree === previousState.tabsByWorktree &&
    state.groupsByWorktree === previousState.groupsByWorktree &&
    state.activeGroupIdByWorktree === previousState.activeGroupIdByWorktree &&
    state.layoutByWorktree === previousState.layoutByWorktree &&
    state.unifiedTabsByWorktree === previousState.unifiedTabsByWorktree &&
    state.tabBarOrderByWorktree === previousState.tabBarOrderByWorktree &&
    state.activeFileId === previousState.activeFileId &&
    state.activeFileIdByWorktree === previousState.activeFileIdByWorktree &&
    state.activeTabType === previousState.activeTabType &&
    state.activeTabTypeByWorktree === previousState.activeTabTypeByWorktree &&
    getBrowserTabsByWorktree(state) === getBrowserTabsByWorktree(previousState) &&
    getBrowserPagesByWorkspace(state) === getBrowserPagesByWorkspace(previousState) &&
    (state.activeBrowserTabIdByWorktree ?? EMPTY_ACTIVE_BROWSER_TAB_ID_BY_WORKTREE) ===
      (previousState.activeBrowserTabIdByWorktree ?? EMPTY_ACTIVE_BROWSER_TAB_ID_BY_WORKTREE) &&
    state.browserAudiblePageIds === previousState.browserAudiblePageIds &&
    state.browserAudioMutedTabIds === previousState.browserAudioMutedTabIds &&
    browserPageReferenceHandleRecordsEqual(
      state.remoteBrowserPageHandlesByPageId,
      previousState.remoteBrowserPageHandlesByPageId
    ) &&
    state.openFiles === previousState.openFiles &&
    state.editorDrafts === previousState.editorDrafts &&
    state.settings === previousState.settings &&
    state.activeTabId === previousState.activeTabId &&
    state.terminalLayoutsByTabId === previousState.terminalLayoutsByTabId &&
    state.nativeChatLaunchDraftByTabId === previousState.nativeChatLaunchDraftByTabId &&
    selectFolderWorkspaces(state) === selectFolderWorkspaces(previousState)
  )
}

export function getRuntimeMobileSessionSyncKey(
  state: AppState,
  previousState?: AppState,
  previousKey?: RuntimeMobileSessionSyncKey,
  systemPrefersDark = getSystemPrefersDark()
): RuntimeMobileSessionSyncKey {
  const canReusePrevious = previousState !== undefined && previousKey !== undefined
  const themeSystemPrefersDark = getTerminalThemeSystemPrefersDark(state, systemPrefersDark)
  const browserTabsByWorktree = getBrowserTabsByWorktree(state)
  const browserPagesByWorkspace = getBrowserPagesByWorkspace(state)
  const previousBrowserTabsByWorktree = previousState
    ? getBrowserTabsByWorktree(previousState)
    : EMPTY_BROWSER_TABS_BY_WORKTREE
  const previousBrowserPagesByWorkspace = previousState
    ? getBrowserPagesByWorkspace(previousState)
    : EMPTY_BROWSER_PAGES_BY_WORKSPACE
  return {
    terminalLayoutsByTabId: state.terminalLayoutsByTabId,
    nativeChatLaunchDraftByTabId: state.nativeChatLaunchDraftByTabId,
    folderWorkspaces: selectFolderWorkspaces(state),
    groupsByWorktree: state.groupsByWorktree,
    activeGroupIdByWorktree: state.activeGroupIdByWorktree,
    layoutByWorktree: state.layoutByWorktree ?? EMPTY_LAYOUT_BY_WORKTREE,
    unifiedTabsProjection:
      canReusePrevious && state.unifiedTabsByWorktree === previousState.unifiedTabsByWorktree
        ? previousKey.unifiedTabsProjection
        : buildRuntimeMobileUnifiedTabsProjection(state.unifiedTabsByWorktree),
    tabBarOrderByWorktree: state.tabBarOrderByWorktree,
    activeFileId: state.activeFileId,
    activeFileIdByWorktree: state.activeFileIdByWorktree,
    activeTabType: state.activeTabType,
    activeTabTypeByWorktree: state.activeTabTypeByWorktree,
    activeTabId: state.activeTabId,
    activeBrowserTabIdByWorktree:
      state.activeBrowserTabIdByWorktree ?? EMPTY_ACTIVE_BROWSER_TAB_ID_BY_WORKTREE,
    browserAudiblePageIds: state.browserAudiblePageIds,
    browserAudioMutedTabIds: state.browserAudioMutedTabIds,
    generatedTabTitlesEnabled: state.settings?.tabAutoGenerateTitle === true,
    systemPrefersDark: themeSystemPrefersDark,
    terminalThemeProjection:
      canReusePrevious &&
      state.settings === previousState.settings &&
      previousKey.systemPrefersDark === themeSystemPrefersDark
        ? previousKey.terminalThemeProjection
        : JSON.stringify(resolveMobileTerminalTheme(state.settings, systemPrefersDark) ?? null),
    tabsProjection:
      canReusePrevious && state.tabsByWorktree === previousState.tabsByWorktree
        ? previousKey.tabsProjection
        : buildRuntimeMobileTabsProjection(state.tabsByWorktree),
    openFilesProjection:
      canReusePrevious && state.openFiles === previousState.openFiles
        ? previousKey.openFilesProjection
        : buildRuntimeMobileOpenFilesProjection(state.openFiles),
    browserProjection:
      canReusePrevious &&
      browserTabsByWorktree === previousBrowserTabsByWorktree &&
      browserPagesByWorkspace === previousBrowserPagesByWorkspace
        ? previousKey.browserProjection
        : buildRuntimeMobileBrowserProjection(state),
    remoteBrowserPageHandlesByPageId: state.remoteBrowserPageHandlesByPageId,
    editorDraftsProjection:
      canReusePrevious &&
      state.editorDrafts === previousState.editorDrafts &&
      state.openFiles === previousState.openFiles
        ? previousKey.editorDraftsProjection
        : buildRuntimeMobileEditorDraftsProjection(state.editorDrafts, state.openFiles)
  }
}

function editorDraftsEqual(
  a: ReadonlyMap<string, string>,
  b: ReadonlyMap<string, string>
): boolean {
  if (a === b) {
    return true
  }
  if (a.size !== b.size) {
    return false
  }
  for (const [fileId, content] of a) {
    if (b.get(fileId) !== content) {
      return false
    }
  }
  return true
}

export function runtimeMobileSessionSyncKeysEqual(
  a: RuntimeMobileSessionSyncKey,
  b: RuntimeMobileSessionSyncKey
): boolean {
  return (
    a.terminalLayoutsByTabId === b.terminalLayoutsByTabId &&
    a.nativeChatLaunchDraftByTabId === b.nativeChatLaunchDraftByTabId &&
    a.folderWorkspaces === b.folderWorkspaces &&
    a.groupsByWorktree === b.groupsByWorktree &&
    a.activeGroupIdByWorktree === b.activeGroupIdByWorktree &&
    a.layoutByWorktree === b.layoutByWorktree &&
    a.unifiedTabsProjection === b.unifiedTabsProjection &&
    a.tabBarOrderByWorktree === b.tabBarOrderByWorktree &&
    a.activeFileId === b.activeFileId &&
    a.activeFileIdByWorktree === b.activeFileIdByWorktree &&
    a.activeTabType === b.activeTabType &&
    a.activeTabTypeByWorktree === b.activeTabTypeByWorktree &&
    a.activeTabId === b.activeTabId &&
    a.activeBrowserTabIdByWorktree === b.activeBrowserTabIdByWorktree &&
    a.browserAudiblePageIds === b.browserAudiblePageIds &&
    a.browserAudioMutedTabIds === b.browserAudioMutedTabIds &&
    a.generatedTabTitlesEnabled === b.generatedTabTitlesEnabled &&
    a.systemPrefersDark === b.systemPrefersDark &&
    a.terminalThemeProjection === b.terminalThemeProjection &&
    a.tabsProjection === b.tabsProjection &&
    a.openFilesProjection === b.openFilesProjection &&
    a.browserProjection === b.browserProjection &&
    browserPageReferenceHandleRecordsEqual(
      a.remoteBrowserPageHandlesByPageId,
      b.remoteBrowserPageHandlesByPageId
    ) &&
    editorDraftsEqual(a.editorDraftsProjection, b.editorDraftsProjection)
  )
}

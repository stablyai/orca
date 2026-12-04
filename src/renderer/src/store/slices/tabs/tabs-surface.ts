import { workspaceEditorFiles } from '@/store/slices/editor/tabs/workspace-editor-files'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import { linkRecordWrite } from '../../record-transitions/keyed-record-transitions'
import type { AppState } from '../../types'
import { toVisibleTabType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceVisibleTabType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isEditorTabContentType } from '../editor/tabs/editor-tab-content-type'

export type ActiveSurfaceSourceState = Pick<
  AppState,
  | 'activeBrowserTabIdByWorktree'
  | 'activeFileIdByWorktree'
  | 'activeGroupIdByWorktree'
  | 'activeTabIdByWorktree'
  | 'activeTabTypeByWorktree'
  | 'browserTabsByWorktree'
  | 'groupsByWorktree'
  | 'layoutByWorktree'
  | 'openFiles'
  | 'tabsByWorktree'
  | 'unifiedTabsByWorktree'
>

export function deriveActiveSurfaceForWorktree(
  state: ActiveSurfaceSourceState,
  worktreeId: string,
  preferredGroupId?: string | null,
  options?: { preferredTabId?: string; legacySelection?: 'remembered-type' }
): {
  activeBrowserTabId: string | null
  activeFileId: string | null
  activeTabId: string | null
  activeTabType: WorkspaceVisibleTabType
} {
  const groups = state.groupsByWorktree[worktreeId] ?? []
  const activeGroupId = preferredGroupId ?? state.activeGroupIdByWorktree[worktreeId] ?? null
  const activeGroup =
    (activeGroupId ? groups.find((group) => group.id === activeGroupId) : null) ?? groups[0] ?? null
  const activeUnifiedTabId = options?.preferredTabId ?? activeGroup?.activeTabId
  const activeUnifiedTab =
    activeUnifiedTabId != null
      ? ((state.unifiedTabsByWorktree[worktreeId] ?? []).find(
          (tab) =>
            tab.id === activeUnifiedTabId && activeGroup != null && tab.groupId === activeGroup.id
        ) ?? null)
      : null
  const restoredFileId = state.activeFileIdByWorktree[worktreeId] ?? null
  const restoredBrowserTabId = state.activeBrowserTabIdByWorktree[worktreeId] ?? null
  const restoredTerminalTabId = state.activeTabIdByWorktree[worktreeId] ?? null
  const browserTabs = state.browserTabsByWorktree[worktreeId] ?? []
  const terminalTabs = state.tabsByWorktree[worktreeId] ?? []
  const fileStillOpen = restoredFileId
    ? workspaceEditorFiles(state.openFiles, state.unifiedTabsByWorktree[worktreeId]).some(
        (file) => file.id === restoredFileId
      )
    : false
  const browserTabStillOpen = restoredBrowserTabId
    ? browserTabs.some((tab) => tab.id === restoredBrowserTabId)
    : false
  const terminalTabStillExists = restoredTerminalTabId
    ? terminalTabs.some((tab) => tab.id === restoredTerminalTabId)
    : false
  const hasGroupOwnedSurface = groups.length > 0 || Boolean(state.layoutByWorktree[worktreeId])

  const restoreLegacyType = options?.legacySelection === 'remembered-type'
  const restoredTabType = restoreLegacyType
    ? (state.activeTabTypeByWorktree[worktreeId] ?? 'terminal')
    : null
  // Browser/group focus may retain a remembered file; stale chat/simulator fallback must clear it.
  const keepRememberedFileUnderBrowser = restoredTabType === null || restoredTabType === 'browser'

  let activeFileId: string | null
  let activeBrowserTabId: string | null
  let activeTabType: WorkspaceVisibleTabType

  if (activeUnifiedTab) {
    activeFileId = isEditorTabContentType(activeUnifiedTab.contentType)
      ? activeUnifiedTab.entityId
      : fileStillOpen
        ? restoredFileId
        : null
    activeBrowserTabId =
      activeUnifiedTab.contentType === 'browser'
        ? activeUnifiedTab.entityId
        : browserTabStillOpen
          ? restoredBrowserTabId
          : (browserTabs[0]?.id ?? null)
    activeTabType = toVisibleTabType(activeUnifiedTab.contentType)
  } else if (hasGroupOwnedSurface) {
    activeFileId = fileStillOpen ? restoredFileId : null
    activeBrowserTabId = browserTabStillOpen ? restoredBrowserTabId : (browserTabs[0]?.id ?? null)
    // Why: focusing an empty split should target its default terminal area, not the previously active browser/editor in another group.
    activeTabType = 'terminal'
  } else if (restoredTabType === 'terminal') {
    activeFileId = fileStillOpen ? restoredFileId : null
    activeBrowserTabId = browserTabStillOpen ? restoredBrowserTabId : (browserTabs[0]?.id ?? null)
    activeTabType = 'terminal'
  } else if (restoredTabType === 'editor' && fileStillOpen) {
    activeFileId = restoredFileId
    activeBrowserTabId = browserTabStillOpen ? restoredBrowserTabId : (browserTabs[0]?.id ?? null)
    activeTabType = 'editor'
  } else if (browserTabStillOpen) {
    activeFileId = keepRememberedFileUnderBrowser && fileStillOpen ? restoredFileId : null
    activeBrowserTabId = restoredBrowserTabId
    activeTabType = 'browser'
  } else if (fileStillOpen) {
    activeFileId = restoredFileId
    activeBrowserTabId = browserTabs[0]?.id ?? null
    activeTabType = 'editor'
  } else {
    const fallbackFile =
      workspaceEditorFiles(state.openFiles, state.unifiedTabsByWorktree[worktreeId])[0] ?? null
    const fallbackBrowserTab = browserTabs[0] ?? null
    activeFileId = fallbackFile?.id ?? null
    activeBrowserTabId = fallbackBrowserTab?.id ?? null
    activeTabType = fallbackFile ? 'editor' : fallbackBrowserTab ? 'browser' : 'terminal'
  }

  return {
    activeBrowserTabId,
    activeFileId,
    activeTabId:
      activeUnifiedTab?.contentType === 'terminal'
        ? activeUnifiedTab.entityId
        : terminalTabStillExists
          ? restoredTerminalTabId
          : (terminalTabs[0]?.id ?? null),
    activeTabType
  }
}

function withActiveWorktreeValue<T>(
  record: Record<string, T>,
  worktreeId: string,
  value: T
): Record<string, T> {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return { ...record, [worktreeId]: value }
  }
  // Unchanged entries keep the map identity so session persistence does not rebuild 1,800-key maps.
  if (
    (value === null && record[worktreeId] == null) ||
    (Object.hasOwn(record, worktreeId) && record[worktreeId] === value)
  ) {
    return record
  }
  return linkRecordWrite({ ...record, [worktreeId]: value }, record, [worktreeId])
}

export function buildActiveSurfacePatch(
  state: ActiveSurfaceSourceState,
  worktreeId: string,
  preferredGroupId?: string | null
): Pick<
  AppState,
  | 'activeBrowserTabId'
  | 'activeBrowserTabIdByWorktree'
  | 'activeFileId'
  | 'activeFileIdByWorktree'
  | 'activeTabId'
  | 'activeTabIdByWorktree'
  | 'activeTabType'
  | 'activeTabTypeByWorktree'
> {
  const derived = deriveActiveSurfaceForWorktree(state, worktreeId, preferredGroupId)
  return {
    activeBrowserTabId: derived.activeBrowserTabId,
    activeBrowserTabIdByWorktree: withActiveWorktreeValue(
      state.activeBrowserTabIdByWorktree,
      worktreeId,
      derived.activeBrowserTabId
    ),
    activeFileId: derived.activeFileId,
    activeFileIdByWorktree: withActiveWorktreeValue(
      state.activeFileIdByWorktree,
      worktreeId,
      derived.activeFileId
    ),
    activeTabId: derived.activeTabId,
    activeTabIdByWorktree: withActiveWorktreeValue(
      state.activeTabIdByWorktree,
      worktreeId,
      derived.activeTabId
    ),
    activeTabType: derived.activeTabType,
    activeTabTypeByWorktree: withActiveWorktreeValue(
      state.activeTabTypeByWorktree,
      worktreeId,
      derived.activeTabType
    )
  }
}

/** Per-worktree active surface fields alone, leaving global active* untouched for background/floating worktrees. */
export function buildWorktreeActiveSurfacePatch(
  state: ActiveSurfaceSourceState,
  worktreeId: string,
  preferredGroupId?: string | null
): Pick<
  AppState,
  | 'activeBrowserTabIdByWorktree'
  | 'activeFileIdByWorktree'
  | 'activeTabIdByWorktree'
  | 'activeTabTypeByWorktree'
> {
  const {
    activeBrowserTabIdByWorktree,
    activeFileIdByWorktree,
    activeTabIdByWorktree,
    activeTabTypeByWorktree
  } = buildActiveSurfacePatch(state, worktreeId, preferredGroupId)
  return {
    activeBrowserTabIdByWorktree,
    activeFileIdByWorktree,
    activeTabIdByWorktree,
    activeTabTypeByWorktree
  }
}

export function activeSurfacePatchMatchesState(
  state: Pick<
    AppState,
    | 'activeBrowserTabId'
    | 'activeBrowserTabIdByWorktree'
    | 'activeFileId'
    | 'activeFileIdByWorktree'
    | 'activeTabId'
    | 'activeTabIdByWorktree'
    | 'activeTabType'
    | 'activeTabTypeByWorktree'
  >,
  worktreeId: string,
  patch: Pick<
    AppState,
    | 'activeBrowserTabId'
    | 'activeBrowserTabIdByWorktree'
    | 'activeFileId'
    | 'activeFileIdByWorktree'
    | 'activeTabId'
    | 'activeTabIdByWorktree'
    | 'activeTabType'
    | 'activeTabTypeByWorktree'
  >
): boolean {
  return (
    state.activeBrowserTabId === patch.activeBrowserTabId &&
    state.activeBrowserTabIdByWorktree[worktreeId] ===
      patch.activeBrowserTabIdByWorktree[worktreeId] &&
    state.activeFileId === patch.activeFileId &&
    state.activeFileIdByWorktree[worktreeId] === patch.activeFileIdByWorktree[worktreeId] &&
    state.activeTabId === patch.activeTabId &&
    state.activeTabIdByWorktree[worktreeId] === patch.activeTabIdByWorktree[worktreeId] &&
    state.activeTabType === patch.activeTabType &&
    state.activeTabTypeByWorktree[worktreeId] === patch.activeTabTypeByWorktree[worktreeId]
  )
}

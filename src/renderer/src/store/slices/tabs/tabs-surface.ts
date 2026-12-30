import { workspaceEditorFiles } from '@/store/slices/editor/tabs/workspace-editor-files'
import { linkRecordWrite } from '../../record-transitions/keyed-record-transitions'
import type { AppState } from '../../types'
import { toVisibleTabType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceVisibleTabType } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import { isEditorTabContentType } from '../editor/tabs/editor-tab-content-type'
import type { OpenFile } from '../editor/types/open-file'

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

function idIfOpen(id: string | null | undefined, open: readonly { id: string }[]): string | null {
  return id && open.some((entry) => entry.id === id) ? id : null
}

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
  const browserTabs = state.browserTabsByWorktree[worktreeId] ?? []
  const terminalTabs = state.tabsByWorktree[worktreeId] ?? []
  const editorFiles = (): OpenFile[] =>
    workspaceEditorFiles(state.openFiles, state.unifiedTabsByWorktree[worktreeId])
  // Asks for the files only when one is remembered.
  const storedFileId = state.activeFileIdByWorktree[worktreeId]
  const rememberedFileId = storedFileId ? idIfOpen(storedFileId, editorFiles()) : null
  const rememberedBrowserTabId = idIfOpen(
    state.activeBrowserTabIdByWorktree[worktreeId],
    browserTabs
  )

  const activeTabId =
    activeUnifiedTab?.contentType === 'terminal'
      ? activeUnifiedTab.entityId
      : (idIfOpen(state.activeTabIdByWorktree[worktreeId], terminalTabs) ??
        terminalTabs[0]?.id ??
        null)
  const activeBrowserTabId =
    activeUnifiedTab?.contentType === 'browser'
      ? activeUnifiedTab.entityId
      : (rememberedBrowserTabId ?? browserTabs[0]?.id ?? null)
  const surfaceOf = (activeTabType: WorkspaceVisibleTabType, activeFileId: string | null) => ({
    activeBrowserTabId,
    activeFileId,
    activeTabId,
    activeTabType
  })

  if (activeUnifiedTab) {
    return surfaceOf(
      toVisibleTabType(activeUnifiedTab.contentType),
      isEditorTabContentType(activeUnifiedTab.contentType)
        ? activeUnifiedTab.entityId
        : rememberedFileId
    )
  }
  if (groups.length > 0 || state.layoutByWorktree[worktreeId]) {
    // Why: focusing an empty split should target its default terminal area, not the previously active browser/editor in another group.
    return surfaceOf('terminal', rememberedFileId)
  }
  const rememberedType =
    options?.legacySelection === 'remembered-type'
      ? (state.activeTabTypeByWorktree[worktreeId] ?? 'terminal')
      : null
  if (rememberedType === 'terminal') {
    return surfaceOf('terminal', rememberedFileId)
  }
  if (rememberedType === 'editor' && rememberedFileId) {
    return surfaceOf('editor', rememberedFileId)
  }
  if (rememberedBrowserTabId) {
    // A group focus (no remembered type) or a browser keeps the file; a stale chat or simulator clears it.
    const keepsFile = rememberedType === null || rememberedType === 'browser'
    return surfaceOf('browser', keepsFile ? rememberedFileId : null)
  }
  if (rememberedFileId) {
    return surfaceOf('editor', rememberedFileId)
  }
  const firstFile = editorFiles()[0]
  return firstFile
    ? surfaceOf('editor', firstFile.id)
    : surfaceOf(browserTabs[0] ? 'browser' : 'terminal', null)
}

function withActiveWorktreeValue<T>(
  record: Record<string, T>,
  worktreeId: string,
  value: T
): Record<string, T> {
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

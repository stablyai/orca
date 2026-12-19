import { editorContentIsReferenced } from './workspace-editor-files'
import type { AppState } from '../../../types'
import type { EditorSlice } from '../types/editor-slice'
import type { EditorTabSelection, OpenFile } from '../types/open-file'
import { resolveEditorOpenTargetGroupId } from './editor-open-target-group'
import { areEditorPreviewTabsEnabled } from './editor-preview-tab-setting'
import { isEditorTabContentType, type EditorTabContentType } from './editor-tab-content-type'
import { getOpenFileExecutionHostId } from '@/lib/workspace/ownership/unified-tab-host-ownership'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'
import {
  openEditorTabThroughLayoutOwner,
  sendReusedEditorTabToLayoutOwner
} from './editor-tab-open-through-layout-owner'
import {
  findLonePaneSourceGroupId,
  resolveAutoPlacementGroupId
} from '../../tabs/lone-pane-split-source'

export function openWorkspaceEditorItem(
  getState: () => AppState,
  fileId: string,
  worktreeId: string,
  label: string,
  contentType: EditorTabContentType,
  isPreview?: boolean,
  targetGroupId?: string,
  selection: EditorTabSelection = 'focus',
  /** Where in its group a reopened tab goes back to. */
  index?: number,
  placementFixed?: boolean
): string {
  let state = getState()
  // A worktree shows one graph or PR tab; another workspace (a folder's repo cards) shows one per worktree.
  const isWorktreeSingleton = contentType === 'git-graph' || contentType === 'pull-request'
  const crossWorkspace =
    isWorktreeSingleton &&
    state.openFiles.some((file) => file.id === fileId && file.worktreeId !== worktreeId)
  const singletonTab = isWorktreeSingleton
    ? state.unifiedTabsByWorktree?.[worktreeId]?.find(
        (tab) => tab.contentType === contentType && (!crossWorkspace || tab.entityId === fileId)
      )
    : undefined
  if (singletonTab) {
    state.activateTab?.(singletonTab.id, { worktreeId })
    return singletonTab.id
  }
  const fixedTabId =
    isWorktreeSingleton && !crossWorkspace ? `${worktreeId}::${contentType}` : undefined
  // Why: a background open (CLI, phone) promises not to move the desktop, so no automatic placement.
  const fixedPlacement = placementFixed || selection !== 'focus'
  const resolvedGroupId = resolveEditorOpenTargetGroupId(state, worktreeId, targetGroupId, {
    placementFixed: fixedPlacement
  })
  if (resolvedGroupId) {
    const existing = state.findTabForEntityInGroup?.(
      worktreeId,
      resolvedGroupId,
      fileId,
      contentType
    )
    if (existing) {
      // An open that rewrote the tab's file record or view reaches main.

      sendReusedEditorTabToLayoutOwner(state, existing)

      if (selection !== 'none') {
        // Why: sidebar preview reopens focus the tab without promoting it; explicit activation still promotes previews by default.
        state.activateTab?.(existing.id, {
          preservePreview: isPreview,
          ...(selection === 'background' ? { recordFocus: false } : {})
        })
      }
      return existing.id
    }
  }
  // Why: main draws this tab, so createUnifiedTab's automatic placement never runs; split beside a lone pane here.
  const besideGroupId = fixedPlacement
    ? null
    : resolveAutoPlacementGroupId(state, worktreeId, resolvedGroupId, contentType)
  if (besideGroupId !== null) {
    state = getState()
  }
  const groupId = besideGroupId ?? resolvedGroupId
  const drawHere = (id?: string): Tab | undefined => {
    const file = isEditorTabContentType(contentType)
      ? state.openFiles.find((entry) => entry.id === fileId)
      : undefined
    return state.createUnifiedTab?.(worktreeId, contentType, {
      ...(id ? { id } : {}),
      entityId: fileId,
      label,
      isPreview,
      // Cross-workspace views use the placement host; the file retains its content host.
      ...(file?.worktreeId === worktreeId
        ? { executionHostId: getOpenFileExecutionHostId(file) }
        : {}),
      ...(groupId ? { targetGroupId: groupId } : {}),
      ...(selection === 'none' ? { activate: false } : {}),
      ...(selection === 'background' ? { recordFocus: false } : {}),
      ...(fixedPlacement || besideGroupId !== null ? { placementFixed: true } : {})
    })
  }
  // Main opens the tab under the window's proposed id and its frame draws it.

  const sent = openEditorTabThroughLayoutOwner(state, {
    fileId,
    fixedTabId,
    worktreeId,
    contentType,
    isPreview: isPreview === true,
    groupId,
    selection,
    index,
    drawHere
  })
  if (sent) {
    return sent
  }

  return drawHere(fixedTabId)?.id ?? fileId
}
export function getReplaceablePreviewFileId(
  state: Pick<
    AppState,
    'openFiles' | 'unifiedTabsByWorktree' | 'layoutByWorktree' | 'groupsByWorktree' | 'settings'
  >,
  worktreeId: string,
  targetGroupId: string | undefined,
  contentType?: EditorTabContentType
): string | null {
  // Why: callers resolve intent first, but this helper is shared by five open paths — keep it correct for a caller that doesn't.
  if (!areEditorPreviewTabsEnabled(state)) {
    return null
  }
  // Why: this open is about to become a new right pane, so it replaces nothing — evicting here
  // would delete the left pane's OpenFile and leave its tab with nothing behind it.
  // A diff never splits a lone pane (resolveAutoPlacementGroupId), so it may replace there.
  if (contentType !== 'diff' && findLonePaneSourceGroupId(state, worktreeId, targetGroupId)) {
    return null
  }
  const tabsForWorktree = state.unifiedTabsByWorktree?.[worktreeId] ?? []
  const previewTab = tabsForWorktree.find(
    (tab) =>
      (!targetGroupId || tab.groupId === targetGroupId) &&
      tab.isPreview &&
      isEditorTabContentType(tab.contentType)
  )
  return previewTab && !editorContentIsReferenced(state, previewTab.entityId, previewTab.id)
    ? (state.openFiles.find((file) => file.id === previewTab.entityId)?.id ?? null)
    : null
}

export function removeEditorStateForReplacedPreview(
  state: Pick<
    EditorSlice,
    | 'editorDrafts'
    | 'editorCursorLine'
    | 'markdownViewMode'
    | 'markdownRichModeSizeOverride'
    | 'editorViewMode'
    | 'markdownFrontmatterVisible'
    | 'markdownTableOfContentsVisible'
    | 'openFiles'
  >,
  replacedFile: Pick<OpenFile, 'id' | 'markdownPreviewSourceFileId'>,
  nextFileId: string
): Pick<
  EditorSlice,
  | 'editorDrafts'
  | 'editorCursorLine'
  | 'markdownViewMode'
  | 'markdownRichModeSizeOverride'
  | 'editorViewMode'
  | 'markdownFrontmatterVisible'
  | 'markdownTableOfContentsVisible'
> {
  const visibilityKeys = [
    replacedFile.id,
    ...(replacedFile.markdownPreviewSourceFileId ? [replacedFile.markdownPreviewSourceFileId] : [])
  ].filter(
    (key) =>
      key !== nextFileId &&
      !state.openFiles.some(
        (file) =>
          file.id !== replacedFile.id &&
          (file.id === key || file.markdownPreviewSourceFileId === key)
      )
  )
  if (replacedFile.id === nextFileId) {
    return {
      editorDrafts: state.editorDrafts,
      editorCursorLine: state.editorCursorLine,
      markdownViewMode: state.markdownViewMode,
      markdownRichModeSizeOverride: state.markdownRichModeSizeOverride,
      editorViewMode: state.editorViewMode,
      markdownFrontmatterVisible: state.markdownFrontmatterVisible,
      markdownTableOfContentsVisible: state.markdownTableOfContentsVisible
    }
  }
  return {
    editorDrafts: Object.fromEntries(
      Object.entries(state.editorDrafts).filter(([fileId]) => fileId !== replacedFile.id)
    ),
    editorCursorLine: Object.fromEntries(
      Object.entries(state.editorCursorLine).filter(([fileId]) => fileId !== replacedFile.id)
    ),
    markdownViewMode: Object.fromEntries(
      Object.entries(state.markdownViewMode).filter(([fileId]) => fileId !== replacedFile.id)
    ),
    markdownRichModeSizeOverride: Object.fromEntries(
      Object.entries(state.markdownRichModeSizeOverride).filter(
        ([fileId]) => fileId !== replacedFile.id
      )
    ),
    editorViewMode: Object.fromEntries(
      Object.entries(state.editorViewMode).filter(([fileId]) => fileId !== replacedFile.id)
    ),
    markdownFrontmatterVisible: removeMarkdownVisibilityKeys(
      state.markdownFrontmatterVisible,
      visibilityKeys
    ),
    markdownTableOfContentsVisible: removeMarkdownVisibilityKeys(
      state.markdownTableOfContentsVisible,
      visibilityKeys
    )
  }
}

export function removeMarkdownVisibilityKeys(
  visibility: Record<string, boolean>,
  keysToRemove: readonly string[]
): Record<string, boolean> {
  let next: Record<string, boolean> | null = null
  for (const key of keysToRemove) {
    if (!(key in visibility)) {
      continue
    }
    next ??= { ...visibility }
    delete next[key]
  }
  return next ?? visibility
}

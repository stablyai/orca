import { closedEditorFileSnapshot } from './closed-editor-file-snapshot'
import { workspaceEditorFiles } from '../tabs/workspace-editor-files'
import type { EditorSlice } from '../types/editor-slice'
import {
  createRecentlyClosedTabPositionIndex,
  restoreRecentlyClosedTabPosition,
  type RecentlyClosedTabPosition
} from '../../tabs/recently-closed-tab-position'
import { pushRecentlyClosedTabKind } from '../../tabs/recently-closed-tabs'
import { notifyHostOfMirroredEditorClose } from '@/runtime/web-session-tabs-sync/closing/close-mirrored-editor-tab'
import {
  type ClosedEditorTabSnapshot,
  MAX_RECENT_CLOSED_EDITOR_TABS,
  type OpenFile
} from '../types/open-file'
import {
  findReusableEditorFile,
  getReusableOpenFileModes,
  mayShareEditorBackingFile
} from '../file-ids/editor-file-ids'
import {
  deleteUntouchedUntitledFile,
  shouldDeleteUntouchedUntitledFile
} from '../tabs/untitled-file-cleanup'
import { unifiedTabsKeepWorktreeSelected } from '../tabs/unified-tabs-keep-worktree-selected'
import { isEditorTabContentType } from '../tabs/editor-tab-content-type'
import { resolveEditorOpenTargetGroupId } from '../tabs/editor-open-target-group'
import {
  afterPendingEntityTabs,
  afterPendingTabs,
  hasPendingEntityTab
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { AppState, AppStoreGet, AppStoreSet } from '../../../types'
import type { Tab } from '../../../../../../shared/workspace-layout/tab-groups/tab-types'

export function createRecentlyClosedEditorTabs(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<EditorSlice, 'reopenClosedEditorTab' | 'closeAllFiles'> {
  return {
    reopenClosedEditorTab: (worktreeId, closed) => {
      const stack = get().recentlyClosedEditorTabsByWorktree[worktreeId] ?? []
      const next = closed ? stack.find((entry) => entry === closed) : stack[0]
      if (!next) {
        return false
      }
      set((s) => ({
        recentlyClosedEditorTabsByWorktree: {
          ...s.recentlyClosedEditorTabsByWorktree,
          [worktreeId]: (s.recentlyClosedEditorTabsByWorktree[worktreeId] ?? []).filter(
            (entry) => entry !== next
          )
        }
      }))
      const { position, reopenId, closedAt: _closedAt, ...file } = next
      const state = get()
      const openId =
        file.mode === 'diff'
          ? reopenId
          : (findReusableEditorFile(
              state,
              file,
              file.runtimeEnvironmentId,
              getReusableOpenFileModes(file.mode)
            )?.id ?? reopenId)
      const targetGroupId = resolveEditorOpenTargetGroupId(state, worktreeId, position?.groupId)
      // Skip permanent tabs already open in the destination so the next closed tab can reopen.
      const isStillOpen = (state.unifiedTabsByWorktree[worktreeId] ?? []).some(
        (tab) => tab.entityId === openId && tab.groupId === targetGroupId && !tab.isPreview
      )
      if (isStillOpen) {
        return false
      }
      const groups = get().groupsByWorktree[worktreeId] ?? []
      // A collapsed split's indices describe a group that no longer exists; reopen where an untargeted open would.
      const placement =
        position?.groupId === undefined || groups.some((group) => group.id === position.groupId)
          ? position
          : undefined
      const tabIdsBeforeReopen = new Set(
        (get().unifiedTabsByWorktree[worktreeId] ?? []).map(({ id }) => id)
      )
      // Main opens a new tab at its old place in one command.
      const restoredFileId = get().openFile(file, {
        targetGroupId: placement?.groupId,
        placementWorkspaceId: worktreeId,
        reopenId,
        ...(placement?.groupIndex !== undefined ? { groupIndex: placement.groupIndex } : {})
      })
      const restore = (id: string) =>
        afterPendingEntityTabs(worktreeId, id, () => {
          const drawnTab = (get().unifiedTabsByWorktree[worktreeId] ?? []).find(
            (tab) => tab.entityId === id && !tabIdsBeforeReopen.has(tab.id)
          )
          const pos = reopenedEditorTabPosition(placement, position?.isPinned === true, drawnTab)
          restoreRecentlyClosedTabPosition(get, worktreeId, id, pos)
        })
      void (typeof restoredFileId === 'string'
        ? restore(restoredFileId)
        : restoredFileId.then((id) => id && restore(id)))
      return true
    },

    closeAllFiles: () => {
      const state = get()
      const activeWorktreeId = state.activeWorktreeId

      const pendingFilesByPath = new Map<string, OpenFile[]>()
      for (const file of state.openFiles) {
        if (file.isDirty || file.id in state.editorDrafts) {
          const pendingFiles = pendingFilesByPath.get(file.filePath) ?? []
          pendingFiles.push(file)
          pendingFilesByPath.set(file.filePath, pendingFiles)
        }
      }
      // Why: like closeFile — untitled unedited files are empty placeholders that shouldn't survive close-all.
      const untitledToDelete = state.openFiles.filter(
        (f) =>
          shouldDeleteUntouchedUntitledFile(f, f.id in state.editorDrafts) &&
          (!activeWorktreeId || f.worktreeId === activeWorktreeId) &&
          !(pendingFilesByPath.get(f.filePath) ?? []).some((candidate) =>
            mayShareEditorBackingFile(candidate, f)
          )
      )
      const untitledIdsToDelete = new Set(untitledToDelete.map((file) => file.id))
      const closingFiles = activeWorktreeId
        ? workspaceEditorFiles(state.openFiles, state.unifiedTabsByWorktree[activeWorktreeId])
        : state.openFiles
      // closeAll bypasses closeFile; notify removed mirrors’ hosts or next snapshot reopens them.
      for (const file of closingFiles) {
        notifyHostOfMirroredEditorClose(state, file.worktreeId, file.id)
      }

      const closingItemIds = Object.values(state.unifiedTabsByWorktree ?? {})
        .flat()
        .filter(
          (item) =>
            isEditorTabContentType(item.contentType) &&
            (!activeWorktreeId || item.worktreeId === activeWorktreeId)
        )
        .map((item) => item.id)
      // `recorded`: the store the reopen records are read from; `kept`: files a close left open.
      const cleanUp = (recorded: AppState | null, kept: ReadonlySet<string>): void => {
        set((s) => {
          const records = recorded ?? s
          const filterByIds = <T>(record: Record<string, T>, ids: ReadonlySet<string>) =>
            Object.fromEntries(Object.entries(record).filter(([id]) => ids.has(id)))
          if (!activeWorktreeId) {
            return {
              openFiles: s.openFiles.filter((f) => kept.has(f.id)),
              editorDrafts: filterByIds(s.editorDrafts, kept),
              frameEditorDraftsByFileId: filterByIds(s.frameEditorDraftsByFileId, kept),
              editorCursorLine: filterByIds(s.editorCursorLine, kept),
              activeFileId: null,
              activeTabType: 'terminal',
              markdownViewMode: filterByIds(s.markdownViewMode, kept),
              markdownRichModeSizeOverride: filterByIds(s.markdownRichModeSizeOverride, kept),
              editorViewMode: filterByIds(s.editorViewMode, kept),
              markdownFrontmatterVisible: filterByIds(s.markdownFrontmatterVisible, kept),
              markdownTableOfContentsVisible: filterByIds(s.markdownTableOfContentsVisible, kept),
              pendingEditorReveal: null,
              pendingEditorFocusRequest: null
            }
          }
          const newFiles = s.openFiles.filter(
            (f) =>
              !closingFiles.some((file) => file.id === f.id) ||
              kept.has(f.id) ||
              Object.entries(s.unifiedTabsByWorktree).some(
                ([id, tabs]) => id !== activeWorktreeId && tabs.some((tab) => tab.entityId === f.id)
              ) ||
              hasPendingEntityTab(null, f.id)
          )
          const remainingFileIds = new Set(newFiles.map((f) => f.id))
          const newEditorDrafts = filterByIds(s.editorDrafts, remainingFileIds)
          const newFrameEditorDraftsByFileId = filterByIds(
            s.frameEditorDraftsByFileId,
            remainingFileIds
          )
          const newMarkdownViewMode = filterByIds(s.markdownViewMode, remainingFileIds)
          const newMarkdownRichModeSizeOverride = filterByIds(
            s.markdownRichModeSizeOverride,
            remainingFileIds
          )
          const newEditorViewMode = filterByIds(s.editorViewMode, remainingFileIds)
          const newMarkdownFrontmatterVisible = filterByIds(
            s.markdownFrontmatterVisible,
            remainingFileIds
          )
          const newMarkdownTableOfContentsVisible = filterByIds(
            s.markdownTableOfContentsVisible,
            remainingFileIds
          )
          const newEditorCursorLine = filterByIds(s.editorCursorLine, remainingFileIds)
          const newActiveFileIdByWorktree = { ...s.activeFileIdByWorktree }
          delete newActiveFileIdByWorktree[activeWorktreeId]
          const newActiveTabTypeByWorktree = { ...s.activeTabTypeByWorktree }
          const browserTabsForWorktree = s.browserTabsByWorktree[activeWorktreeId] ?? []
          const terminalTabsForWorktree = s.tabsByWorktree[activeWorktreeId] ?? []
          newActiveTabTypeByWorktree[activeWorktreeId] =
            browserTabsForWorktree.length > 0 ? 'browser' : 'terminal'
          // Why: mirrored tabs use host tab ids in tab order while local entries use file ids; remove both shapes.
          const closedFileIds = new Set(closingFiles.map((f) => f.id))
          const closedTabOrderIds = new Set([...closedFileIds, ...closingItemIds])
          const shouldDeactivateWorktree =
            browserTabsForWorktree.length === 0 &&
            terminalTabsForWorktree.length === 0 &&
            !unifiedTabsKeepWorktreeSelected(
              s.unifiedTabsByWorktree?.[activeWorktreeId],
              closedTabOrderIds
            )
          const capturedFiles = workspaceEditorFiles(
            records.openFiles,
            records.unifiedTabsByWorktree[activeWorktreeId]
          ).filter((file) => !kept.has(file.id))
          let nextRecentClosed = s.recentlyClosedEditorTabsByWorktree[activeWorktreeId] ?? []
          let capturedCloseCount = 0
          const closedAt = Date.now()
          // Share one position index or per-file tab/group rescans make close-all cubic.
          const positionIndex = createRecentlyClosedTabPositionIndex(records, activeWorktreeId)
          for (const f of [...capturedFiles].toReversed()) {
            // Skip deleted empty placeholders, ephemeral previews and chat visuals so undo retains useful paths only.
            if (untitledIdsToDelete.has(f.id) || f.mode === 'markdown-preview') {
              continue
            }
            const snap = closedEditorFileSnapshot(f)
            const position = positionIndex.positionFor(f.id)
            nextRecentClosed = [
              {
                ...(snap as ClosedEditorTabSnapshot),
                closedAt,
                reopenId: f.id,
                ...(position ? { position } : {})
              },
              ...nextRecentClosed
            ].slice(0, MAX_RECENT_CLOSED_EDITOR_TABS)
            capturedCloseCount += 1
          }

          return {
            openFiles: newFiles,
            editorDrafts: newEditorDrafts,
            frameEditorDraftsByFileId: newFrameEditorDraftsByFileId,
            editorCursorLine: newEditorCursorLine,
            activeFileId: null,
            // Why: closing every editor can leave no renderable surface; clear the active worktree so the renderer shows the landing page, not a blank workspace.
            activeWorktreeId: shouldDeactivateWorktree ? null : s.activeWorktreeId,
            activeBrowserTabId: shouldDeactivateWorktree
              ? null
              : browserTabsForWorktree.length > 0
                ? (s.activeBrowserTabIdByWorktree[activeWorktreeId] ??
                  browserTabsForWorktree[0]?.id ??
                  null)
                : s.activeBrowserTabId,
            activeTabType: browserTabsForWorktree.length > 0 ? 'browser' : 'terminal',
            markdownViewMode: newMarkdownViewMode,
            markdownRichModeSizeOverride: newMarkdownRichModeSizeOverride,
            editorViewMode: newEditorViewMode,
            markdownFrontmatterVisible: newMarkdownFrontmatterVisible,
            markdownTableOfContentsVisible: newMarkdownTableOfContentsVisible,
            activeFileIdByWorktree: newActiveFileIdByWorktree,
            activeTabTypeByWorktree: newActiveTabTypeByWorktree,
            ...closedEditorTabOrder(s, new Map([[activeWorktreeId, closedTabOrderIds]])),
            // Why: clear the one-shot search reveal; keeping it after closing all editors would make a later reopen jump to an old match.
            pendingEditorReveal: null,
            pendingEditorFocusRequest:
              s.pendingEditorFocusRequest?.worktreeId === activeWorktreeId
                ? null
                : s.pendingEditorFocusRequest,
            recentlyClosedEditorTabsByWorktree: {
              ...s.recentlyClosedEditorTabsByWorktree,
              [activeWorktreeId]: nextRecentClosed
            },
            recentlyClosedTabKindsByWorktree: pushRecentlyClosedTabKind(
              s.recentlyClosedTabKindsByWorktree,
              activeWorktreeId,
              'editor',
              capturedCloseCount
            )
          }
        })
        if (typeof window !== 'undefined') {
          for (const f of untitledToDelete) {
            if (!kept.has(f.id)) {
              deleteUntouchedUntitledFile(get, f)
            }
          }
        }
      }
      // Capture records before frames; drop content only after accepted closes, retaining files for refusals or pending reopen.
      if (closingItemIds.length > 0) {
        for (const itemId of closingItemIds) {
          get().closeUnifiedTab?.(itemId, { editorRetirementHandled: true })
        }
        afterPendingTabs(closingItemIds, () => {
          const tabsNow = get().unifiedTabsByWorktree
          const kept = closingFiles.filter(
            (file) =>
              hasPendingEntityTab(null, file.id) ||
              Object.values(tabsNow)
                .flat()
                .some((tab) => tab.entityId === file.id && isEditorTabContentType(tab.contentType))
          )
          cleanUp(state, new Set(kept.map((file) => file.id)))
        })
        return
      }
      cleanUp(null, new Set())
      for (const itemId of closingItemIds) {
        get().closeUnifiedTab?.(itemId, { editorRetirementHandled: true })
      }
    }
  }
}

/** Pins only a tab this reopen drew, in its group; an open that focused an existing copy leaves that copy's pin alone. */
function reopenedEditorTabPosition(
  placement: RecentlyClosedTabPosition | undefined,
  wasPinned: boolean,
  drawnTab: Pick<Tab, 'groupId'> | undefined
): RecentlyClosedTabPosition | undefined {
  const unpinned = placement && { ...placement, isPinned: false }
  return wasPinned && drawnTab
    ? { ...unpinned, groupId: drawnTab.groupId, isPinned: true }
    : unpinned
}

export function closedEditorTabOrder(
  state: Pick<AppState, 'tabBarOrderByWorktree'>,
  closedIdsByWorkspace: ReadonlyMap<string, ReadonlySet<string>>
): Pick<AppState, 'tabBarOrderByWorktree'> {
  const order = state.tabBarOrderByWorktree && { ...state.tabBarOrderByWorktree }
  if (order) {
    for (const [workspaceId, ids] of closedIdsByWorkspace) {
      order[workspaceId] = (order[workspaceId] ?? []).filter((id) => !ids.has(id))
    }
  }
  return { tabBarOrderByWorktree: order }
}

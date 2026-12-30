import { closedEditorFileSnapshot } from './closed-editor-file-snapshot'
import { closedEditorTabOrder } from './recently-closed-editor-tabs'
import { keepEditsTypedWhileClosing } from './keep-edits-typed-while-closing'
import { findAdjacentOpenFileId } from '../tabs/editor-tab-close-target'
import {
  editorContentIsReferenced,
  editorPlacementIndex,
  workspaceEditorFiles
} from '../tabs/workspace-editor-files'
import type { EditorSlice } from '../types/editor-slice'
import { getRecentlyClosedTabPosition } from '../../tabs/recently-closed-tab-position'
import { pushRecentlyClosedTabKind } from '../../tabs/recently-closed-tabs'
import { notifyHostOfMirroredEditorClose } from '@/runtime/web-session-tabs-sync/closing/close-mirrored-editor-tab'
import { type ClosedEditorTabSnapshot, MAX_RECENT_CLOSED_EDITOR_TABS } from '../types/open-file'
import { removeMarkdownVisibilityKeys } from '../tabs/workspace-editor-item'
import {
  deleteUntouchedUntitledFile,
  shouldDeleteUntouchedUntitledFile
} from '../tabs/untitled-file-cleanup'
import { unifiedTabsKeepWorktreeSelected } from '../tabs/unified-tabs-keep-worktree-selected'
import { mayShareEditorBackingFile } from '../file-ids/editor-file-ids'
import { isSameOwnedDocument } from '../file-ids/same-owned-editor-document'
import { omitFileKeys } from '../buffers/editor-draft-state'
import { isEditorTabContentType } from '../tabs/editor-tab-content-type'
import { closeFileTabsThroughLayoutOwner } from '../tabs/editor-tab-close-through-layout-owner'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createCloseFileAction(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<EditorSlice, 'closeFile'> {
  return {
    closeFile: (fileId, opts) => {
      // Why: capture untitled+dirty state before set() mutates the store, so cleanup of throwaway untitled files can decide after removal.
      const preClose = get().openFiles.find((f) => f.id === fileId)
      const state = get()
      const owners = editorPlacementIndex(state.unifiedTabsByWorktree).workspacesByEntityId.get(
        fileId
      )
      const placementId =
        opts?.placementWorkspaceId ??
        (preClose && owners?.has(preClose.worktreeId)
          ? preClose.worktreeId
          : state.activeWorktreeId && owners?.has(state.activeWorktreeId)
            ? state.activeWorktreeId
            : owners?.size === 1
              ? owners.values().next().value
              : preClose?.worktreeId)
      if (
        (opts?.placementWorkspaceId && owners?.size) ||
        (owners && [...owners].some((id) => id !== placementId))
      ) {
        const tabIds = (placementId ? (state.unifiedTabsByWorktree[placementId] ?? []) : [])
          .filter((tab) => tab.entityId === fileId && isEditorTabContentType(tab.contentType))
          .map((tab) => tab.id)
        state.closeUnifiedTabs(tabIds, { pinConfirmed: opts?.pinConfirmed })
        return
      }
      if (!owners?.size && editorContentIsReferenced(state, fileId)) {
        return
      }
      // Why: stale same-owner records survive tab close; retain other owners and pending drafts.
      const fileIdsToClose = new Set(
        preClose
          ? get()
              .openFiles.filter(
                (file) =>
                  file.id === fileId ||
                  (!opts?.recordOnly &&
                    preClose.mode === 'edit' &&
                    file.mode === 'edit' &&
                    preClose.readOnly !== true &&
                    file.readOnly !== true &&
                    isSameOwnedDocument(file, preClose) &&
                    !get().unifiedTabsByWorktree[file.worktreeId]?.some(
                      (tab) => tab.entityId === file.id && tab.isPinned
                    ) &&
                    ![
                      ...(editorPlacementIndex(
                        get().unifiedTabsByWorktree
                      ).workspacesByEntityId.get(file.id) ?? [])
                    ].some((id) => id !== placementId) &&
                    !file.isDirty &&
                    !(file.id in get().editorDrafts))
              )
              .map((file) => file.id)
          : [fileId]
      )
      const unifiedTabIdsToClose = [...fileIdsToClose].flatMap((id) => [
        ...(editorPlacementIndex(state.unifiedTabsByWorktree).tabIdsByEntityId.get(id) ?? [])
      ])
      const closedTabOrderIds = new Set([...fileIdsToClose, ...unifiedTabIdsToClose])
      const preCloseFiles = get().openFiles.filter((file) => fileIdsToClose.has(file.id))
      // Debounced isDirty can lag real edits; any editorDrafts entry also prevents empty-untitled cleanup.
      const hasDraft = fileId in get().editorDrafts
      const shouldDeleteFromDisk =
        !opts?.recordOnly &&
        preClose !== undefined &&
        shouldDeleteUntouchedUntitledFile(preClose, hasDraft) &&
        !get().openFiles.some(
          (file) => !fileIdsToClose.has(file.id) && mayShareEditorBackingFile(file, preClose)
        )

      // Notify mirrored host closes or its next snapshot reopens the tab.
      for (const file of opts?.recordOnly ? [] : preCloseFiles) {
        notifyHostOfMirroredEditorClose(get(), file.worktreeId, file.id, undefined, {
          // A closing window discards text without asking about the pin, so it cannot vouch for it.
          force:
            opts?.discardUnsavedDraft === true &&
            file.id === fileId &&
            !state.unifiedTabsByWorktree[file.worktreeId]?.some(
              (tab) => tab.entityId === file.id && tab.isPinned
            ),
          pinConfirmed: opts?.pinConfirmed
        })
      }

      // The tab's place is read before main's frame drops the tab.
      const closedPosition = preClose
        ? getRecentlyClosedTabPosition(get(), placementId ?? preClose.worktreeId, fileId)
        : undefined
      const cleanUp = (): void => {
        const keepEditorBuffer =
          opts?.keepEditorBuffer ??
          (opts?.discardUnsavedDraft || opts?.captureRecentlyClosed === false
            ? undefined
            : keepEditsTypedWhileClosing(get, state, [...fileIdsToClose]))
        const deletesFromDisk = shouldDeleteFromDisk && !keepEditorBuffer?.viewIds.has(fileId)
        set((s) => {
          // The frame that dropped the tab may have dropped its record already.
          const closedFile = s.openFiles.find((f) => f.id === fileId) ?? preClose
          const newFiles = s.openFiles.filter((f) => !fileIdsToClose.has(f.id))
          const newEditorDrafts = omitFileKeys(s.editorDrafts, fileIdsToClose)
          const newFrameEditorDraftsByFileId = omitFileKeys(
            s.frameEditorDraftsByFileId,
            fileIdsToClose
          )
          const newMarkdownViewMode = omitFileKeys(s.markdownViewMode, fileIdsToClose)
          const newMarkdownRichModeSizeOverride = omitFileKeys(
            s.markdownRichModeSizeOverride,
            fileIdsToClose
          )
          const newEditorViewMode = omitFileKeys(s.editorViewMode, fileIdsToClose)
          const newEditorCursorLine = omitFileKeys(s.editorCursorLine, fileIdsToClose)
          const markdownVisibilityKeys = new Set(fileIdsToClose)
          for (const file of preCloseFiles) {
            if (file.markdownPreviewSourceFileId) {
              markdownVisibilityKeys.add(file.markdownPreviewSourceFileId)
            }
          }
          const visibilityKeysToRemove = [...markdownVisibilityKeys].filter(
            (key) =>
              !newFiles.some((file) => file.id === key || file.markdownPreviewSourceFileId === key)
          )
          const newMarkdownFrontmatterVisible =
            visibilityKeysToRemove.length > 0
              ? removeMarkdownVisibilityKeys(s.markdownFrontmatterVisible, visibilityKeysToRemove)
              : s.markdownFrontmatterVisible
          const newMarkdownTableOfContentsVisible =
            visibilityKeysToRemove.length > 0
              ? removeMarkdownVisibilityKeys(
                  s.markdownTableOfContentsVisible,
                  visibilityKeysToRemove
                )
              : s.markdownTableOfContentsVisible
          let newActiveId = s.activeFileId
          const newActiveFileIdByWorktree = { ...s.activeFileIdByWorktree }

          if (s.activeFileId && fileIdsToClose.has(s.activeFileId)) {
            const worktreeId = placementId ?? closedFile?.worktreeId ?? s.activeWorktreeId
            const worktreeFiles = worktreeId
              ? workspaceEditorFiles(s.openFiles, s.unifiedTabsByWorktree[worktreeId])
              : s.openFiles
            newActiveId = findAdjacentOpenFileId(worktreeFiles, fileIdsToClose, s.activeFileId)
          }

          const closedWorktreeId = placementId ?? closedFile?.worktreeId
          if (closedWorktreeId) {
            const worktreeFiles = workspaceEditorFiles(
              s.openFiles,
              s.unifiedTabsByWorktree[closedWorktreeId]
            )
            const worktreeActiveFileId = s.activeFileIdByWorktree[closedWorktreeId]
            if (worktreeActiveFileId && fileIdsToClose.has(worktreeActiveFileId)) {
              newActiveFileIdByWorktree[closedWorktreeId] = findAdjacentOpenFileId(
                worktreeFiles,
                fileIdsToClose,
                worktreeActiveFileId
              )
            } else if (s.activeFileId && fileIdsToClose.has(s.activeFileId)) {
              newActiveFileIdByWorktree[closedWorktreeId] = newActiveId
            }
          }

          // Why: editors share a mixed tab strip with browser tabs; closing the last editor should reveal a browser tab before falling back to a terminal.
          const activeWorktreeId = s.activeWorktreeId
          const remainingForWorktree = activeWorktreeId
            ? workspaceEditorFiles(newFiles, s.unifiedTabsByWorktree[activeWorktreeId])
            : newFiles
          const browserTabsForWorktree = activeWorktreeId
            ? (s.browserTabsByWorktree[activeWorktreeId] ?? [])
            : []
          const terminalTabsForWorktree = activeWorktreeId
            ? (s.tabsByWorktree[activeWorktreeId] ?? [])
            : []
          const fallbackBrowserTabId =
            activeWorktreeId && browserTabsForWorktree.length > 0
              ? (s.activeBrowserTabIdByWorktree[activeWorktreeId] ??
                browserTabsForWorktree[0]?.id ??
                null)
              : s.activeBrowserTabId
          // Why: closing a background workspace's file must not change what the focused one shows.
          const closesBackgroundFile =
            activeWorktreeId !== null &&
            closedWorktreeId !== undefined &&
            closedWorktreeId !== activeWorktreeId
          const newActiveTabType =
            remainingForWorktree.length > 0 || closesBackgroundFile
              ? s.activeTabType
              : browserTabsForWorktree.length > 0
                ? 'browser'
                : 'terminal'
          const newActiveTabTypeByWorktree = { ...s.activeTabTypeByWorktree }
          if (activeWorktreeId && remainingForWorktree.length === 0 && !closesBackgroundFile) {
            newActiveTabTypeByWorktree[activeWorktreeId] =
              browserTabsForWorktree.length > 0 ? 'browser' : 'terminal'
          }
          // Structured chats have no legacy terminal row to keep their workspace selected.
          const hasRemainingUnifiedTabs =
            activeWorktreeId !== null &&
            unifiedTabsKeepWorktreeSelected(
              s.unifiedTabsByWorktree?.[activeWorktreeId],
              fileIdsToClose
            )
          const shouldDeactivateWorktree =
            !opts?.recordOnly &&
            activeWorktreeId !== null &&
            !closesBackgroundFile &&
            remainingForWorktree.length === 0 &&
            browserTabsForWorktree.length === 0 &&
            terminalTabsForWorktree.length === 0 &&
            !hasRemainingUnifiedTabs

          // Why: prune the closed id from tabBarOrderByWorktree so stale ids don't shift positions on the next reconcile.
          const worktreeId = placementId ?? closedFile?.worktreeId ?? activeWorktreeId

          let nextRecentlyClosed = s.recentlyClosedEditorTabsByWorktree
          let nextRecentlyClosedKinds = s.recentlyClosedTabKindsByWorktree
          const wtRecent = placementId ?? closedFile?.worktreeId
          // Exclude deleted empty placeholders, ephemeral previews and chat visuals from undo; they have no useful reopen target.
          if (
            closedFile &&
            wtRecent &&
            opts?.captureRecentlyClosed !== false &&
            !deletesFromDisk &&
            closedFile.mode !== 'markdown-preview'
          ) {
            const snap = closedEditorFileSnapshot(closedFile)
            const stack = s.recentlyClosedEditorTabsByWorktree[wtRecent] ?? []
            const position = closedPosition
            nextRecentlyClosed = {
              ...s.recentlyClosedEditorTabsByWorktree,
              [wtRecent]: [
                {
                  ...(snap as ClosedEditorTabSnapshot),
                  closedAt: Date.now(),
                  reopenId: fileId,
                  ...(position ? { position } : {})
                },
                ...stack
              ].slice(0, MAX_RECENT_CLOSED_EDITOR_TABS)
            }
            nextRecentlyClosedKinds = pushRecentlyClosedTabKind(
              s.recentlyClosedTabKindsByWorktree,
              wtRecent,
              'editor'
            )
          }

          return {
            openFiles: newFiles,
            editorDrafts: newEditorDrafts,
            frameEditorDraftsByFileId: newFrameEditorDraftsByFileId,
            editorCursorLine: newEditorCursorLine,
            activeFileId: newActiveId,
            // Why: if the last editor closes with no browser/terminal surface left, return to the landing state like the terminal/browser close handlers do.
            activeWorktreeId: shouldDeactivateWorktree ? null : s.activeWorktreeId,
            activeBrowserTabId: shouldDeactivateWorktree
              ? null
              : activeWorktreeId && remainingForWorktree.length === 0
                ? fallbackBrowserTabId
                : s.activeBrowserTabId,
            activeTabType: newActiveTabType,
            activeFileIdByWorktree: newActiveFileIdByWorktree,
            activeTabTypeByWorktree: newActiveTabTypeByWorktree,
            markdownViewMode: newMarkdownViewMode,
            markdownRichModeSizeOverride: newMarkdownRichModeSizeOverride,
            editorViewMode: newEditorViewMode,
            markdownFrontmatterVisible: newMarkdownFrontmatterVisible,
            markdownTableOfContentsVisible: newMarkdownTableOfContentsVisible,
            ...closedEditorTabOrder(
              s,
              worktreeId ? new Map([[worktreeId, closedTabOrderIds]]) : new Map()
            ),
            pendingEditorReveal: opts?.recordOnly ? s.pendingEditorReveal : null,
            pendingEditorFocusRequest:
              s.pendingEditorFocusRequest && fileIdsToClose.has(s.pendingEditorFocusRequest.fileId)
                ? null
                : s.pendingEditorFocusRequest,
            recentlyClosedEditorTabsByWorktree: nextRecentlyClosed,
            recentlyClosedTabKindsByWorktree: nextRecentlyClosedKinds,
            editorBufferKeepRequest: keepEditorBuffer
          }
        })

        // Eagerly created empty untitled paths are bindable placeholders; delete them after close to avoid disk clutter.
        if (deletesFromDisk && preClose && typeof window !== 'undefined') {
          deleteUntouchedUntitledFile(get, preClose)
        }
      }

      // The file's content goes once main's frame dropped its tabs; a refusal keeps both.
      if (unifiedTabIdsToClose.length > 0) {
        closeFileTabsThroughLayoutOwner(
          get,
          unifiedTabIdsToClose,
          { worktreeId: preClose?.worktreeId ?? '', fileId },
          cleanUp,
          opts?.captureRecentlyClosed === false ? 'cleanup' : undefined
        )
        return
      }
      cleanUp()
    }
  }
}

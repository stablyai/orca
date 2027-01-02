import { editorPlacementIntent } from '../tabs/editor-placement-intent'
import { openWorkspaceEditorItem } from '../tabs/workspace-editor-item'
import { editorTabContentTypeForMode } from '../tabs/editor-tab-content-type'
import { isLiveLinkOpenGroup as isLiveEditorOpenGroup } from '../../../../lib/links/placement/link-open-intent'
import { createEditorFocusRequest, watchTyping } from '../focus/editor-focus-reveal'
import { editorBufferIdForFile } from '../buffers/editor-buffer-identity-cache'
import { dropKeptLateEdits } from '../buffers/editor-buffer-kept'
import { isSvgFilePath } from '#shared/file-preview/svg-document'
import { noteUserFilePick } from '@/lib/workspace/activation/workspace-switch-user-act'
import { notifyEditorFileChosen } from './editor-file-chosen'
import { isTabShownElsewhere } from './open-in-window-showing-file'
import { applyOpenFileToState } from './open-file-apply'
import type { OpenFileApplyScratch } from './open-file-apply'
import {
  afterPendingGroupOpens,
  afterPendingTab,
  isPendingTab,
  pendingTabGroupId
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { EditorSlice } from '../types/editor-slice'
import type { OpenFile } from '../types/open-file'
import type { OpenFileOptions } from '../types/editor-files-slice'
import type { EditorOpenLinkIntent, EditorOpenResult } from '../types/editor-open-link-intent'
import { limitEditorTabs } from '../tabs/editor-tab-limit'
import { resolveEditorPreviewIntent } from '../tabs/editor-preview-tab-setting'
import { resolveEditorOpenTargetGroupId } from '../tabs/editor-open-target-group'
import { editorFileAliasCandidates, findEditorFileAlias } from './local-editor-file-alias'
import type { AppStoreGet, AppStoreSet } from '../../../types'

/** Finds the pane the user types in while a tab waits to be drawn in `openingGroupId`. */
function watchTypingInPanes(
  get: AppStoreGet,
  worktreeId: string,
  openingGroupId: string | undefined
) {
  let typedGroupId: string | undefined
  let typedTabId: string | null | undefined
  const groupWithId = (groupId: string | undefined) =>
    get().groupsByWorktree[worktreeId]?.find(({ id }) => id === groupId)
  const { field, stop } = watchTyping(() => {
    // Focusing a pane makes its group the active one; the late tab may change that.
    typedGroupId = get().activeGroupIdByWorktree[worktreeId]
    typedTabId = groupWithId(typedGroupId)?.activeTabId
  })
  const typesInPane = (): boolean =>
    get().activeWorktreeId === worktreeId &&
    !!field()?.closest('[data-terminal-workbench-container]')
  return {
    field,
    stop,
    groupId: () => (typesInPane() ? typedGroupId : undefined),
    /** The tab would cover the field. */
    wouldBeCovered: (): boolean =>
      typesInPane() &&
      (!openingGroupId ||
        !typedGroupId ||
        (typedGroupId === openingGroupId &&
          (!typedTabId || !!groupWithId(typedGroupId)?.tabOrder.includes(typedTabId))))
  }
}

/** The open made its file the active one; Save must mean the file in front again. */
function returnToFrontGroup(
  get: AppStoreGet,
  worktreeId: string,
  frontGroupId: string,
  openedGroupId: string | undefined
): void {
  const { activeWorktreeId, activeGroupIdByWorktree, groupsByWorktree } = get()
  const groupId = activeGroupIdByWorktree[worktreeId]
  const movedOn =
    activeWorktreeId !== worktreeId || (groupId !== frontGroupId && groupId !== openedGroupId)
  const front = groupsByWorktree[worktreeId]?.find(({ id }) => id === frontGroupId)
  if (front && !movedOn) {
    get().focusGroup(worktreeId, front.id)
  }
}

export function createOpenFileAction(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<EditorSlice, 'openFile' | 'openFileForLink'> {
  const open = (
    file: Omit<OpenFile, 'id' | 'isDirty'>,
    options: OpenFileOptions | undefined,
    linkIntent: EditorOpenLinkIntent | null,
    /** The view once it is drawn; null when none was, with the file's id if another window shows it. */
    onShown?: (result: EditorOpenResult | null, fileIdElsewhere?: string) => void,
    alias?: OpenFile,
    isCurrentRequest?: () => boolean
  ): { fileId: string; result: EditorOpenResult | null } => {
    const editorItemWorktreeId = options?.placementWorkspaceId ?? file.worktreeId
    const previousTabs =
      file.mode === 'edit' &&
      (options?.selection ?? 'focus') === 'focus' &&
      get().settings?.editorTabLimit
        ? (get().unifiedTabsByWorktree[editorItemWorktreeId] ?? [])
        : undefined
    const intent = editorPlacementIntent(get, editorItemWorktreeId, {
      action: 'openFile',
      args: [file, options]
    })
    const scratch: OpenFileApplyScratch = {
      editorItemFileId: file.filePath,
      editorItemTargetGroupId: options?.targetGroupId,
      editorItemIsPreview: false,
      refused: false
    }
    set((s) => {
      const patch = applyOpenFileToState(s, file, options, scratch, linkIntent, alias)
      if (scratch.refused) {
        return patch
      }
      intent.register(scratch.editorItemFileId)
      const created = options?.newlyCreated
        ? patch.openFiles?.find((open) => open.id === scratch.editorItemFileId)
        : undefined
      const createdId = created && editorBufferIdForFile(created, s)
      // Why: a heading anchor belongs to the link open that armed it after this; a later open must not jump to it.
      return {
        ...patch,
        ...(createdId === undefined
          ? {}
          : {
              editorBufferKept: dropKeptLateEdits(
                s.editorBufferKept,
                (_workspace, recordId) => recordId === createdId
              )
            }),
        // Why: a new SVG has nothing to preview; set once here so typing never flips the view.
        ...(options?.newlyCreated && isSvgFilePath(file.filePath)
          ? {
              markdownViewMode: {
                ...(patch.markdownViewMode ?? s.markdownViewMode),
                [scratch.editorItemFileId]: 'source'
              }
            }
          : {}),
        pendingMarkdownAnchor: null
      }
    })
    if (scratch.refused) {
      intent.finish(null)
      onShown?.(null)
      return { fileId: scratch.editorItemFileId, result: null }
    }
    if (options?.selection !== 'none') {
      if (options?.selection !== 'background') {
        noteUserFilePick(scratch.editorItemFileId)
      }
      notifyEditorFileChosen(scratch.editorItemFileId)
    }
    // Why: a reentrant update may remove the chosen group after selection; never recreate it.
    if (
      linkIntent &&
      scratch.editorItemTargetGroupId &&
      !isLiveEditorOpenGroup(get(), editorItemWorktreeId, scratch.editorItemTargetGroupId)
    ) {
      intent.finish(null)
      onShown?.(null)
      return { fileId: scratch.editorItemFileId, result: null }
    }
    let typing: ReturnType<typeof watchTypingInPanes> | undefined
    // A tab drawn late must not cover the pane, chat or terminal the user types in by then.
    const staysBehindTyping = (): boolean => typing?.wouldBeCovered() === true
    const editorItemViewStateId =
      intent.finish(() =>
        openWorkspaceEditorItem(
          get(),
          scratch.editorItemFileId,
          editorItemWorktreeId,
          scratch.editorItemRelativePath ?? file.relativePath,
          editorTabContentTypeForMode(file.mode),
          scratch.editorItemIsPreview,
          scratch.editorItemTargetGroupId,
          options?.selection,
          options?.groupIndex,
          { isCurrentRequest, staysBehindTyping }
        )
      ) ?? scratch.editorItemFileId
    const { splitGroupId } = scratch
    if (splitGroupId) {
      // Why: main may answer with a tab another window shows, which never fills the split.
      afterPendingGroupOpens(splitGroupId, () =>
        get().closeEmptyGroup(editorItemWorktreeId, splitGroupId)
      )
    }
    const proposedGroupId =
      pendingTabGroupId(editorItemViewStateId) ?? scratch.editorItemTargetGroupId
    const settled: { ran: boolean; result: EditorOpenResult | null } = { ran: false, result: null }
    // A file the user just created is where they mean to type next.
    if (
      options?.selection !== 'none' &&
      !options?.newlyCreated &&
      typeof document !== 'undefined' &&
      isPendingTab(editorItemViewStateId)
    ) {
      typing = watchTypingInPanes(get, editorItemWorktreeId, proposedGroupId)
    }
    // Why after: a new tab is drawn only with main's frame.
    afterPendingTab(editorItemViewStateId, (shownId) => {
      settled.ran = true
      typing?.stop()
      const staysBehind = typing?.wouldBeCovered()
      const typedGroupId = typing?.groupId()
      const typedField = typing?.field()
      if (shownId === null) {
        onShown?.(null)
        return
      }
      if (scratch.recordPreviewMainReplaced) {
        set(scratch.recordPreviewMainReplaced)
      }
      // Once the owner has drawn a tab, navigation leaves it open in the background.
      if ((options?.focusEditor || typedField) && isCurrentRequest?.() !== false && !staysBehind) {
        set({
          pendingEditorFocusRequest: {
            ...createEditorFocusRequest({
              fileId: scratch.editorItemFileId,
              worktreeId: file.worktreeId,
              viewStateId: shownId
            }),
            // The file search or another split keeps the keyboard.
            ...(typedField ? { focusedAtOpen: null } : {})
          }
        })
      }
      // Why: openWorkspaceEditorItem falls back to the file id when no tab exists; that is not a view.
      const view = (get().unifiedTabsByWorktree?.[editorItemWorktreeId] ?? []).find(
        (tab) => tab.id === shownId && tab.entityId === scratch.editorItemFileId
      )
      if (view && previousTabs && isCurrentRequest?.() !== false) {
        limitEditorTabs(get(), view, previousTabs)
      }
      settled.result = view
        ? { fileId: scratch.editorItemFileId, viewStateId: view.id, groupId: view.groupId }
        : null
      const isElsewhere =
        !view &&
        shownId !== editorItemViewStateId &&
        isTabShownElsewhere(get(), editorItemWorktreeId, shownId)
      onShown?.(settled.result, isElsewhere ? scratch.editorItemFileId : undefined)
      if (typedGroupId) {
        returnToFrontGroup(get, editorItemWorktreeId, typedGroupId, view?.groupId)
      }
    })
    // A tab main has yet to draw: the view the window proposed, shown once its frame is in.
    const proposed = proposedGroupId
      ? {
          fileId: scratch.editorItemFileId,
          viewStateId: editorItemViewStateId,
          groupId: proposedGroupId
        }
      : null
    return { fileId: scratch.editorItemFileId, result: settled.ran ? settled.result : proposed }
  }

  const isStillOpen = (candidate: OpenFile): boolean =>
    Object.hasOwn(get().editorBufferIdOf, candidate.id)
  const pendingOpens = new Map<string, symbol>()
  return {
    openFile: (file, options, isCurrentRequest) => {
      const workspaceId = options?.placementWorkspaceId ?? file.worktreeId
      const selects = options?.selection !== 'none'
      if (selects) {
        pendingOpens.delete(workspaceId)
      }
      const candidates = editorFileAliasCandidates(get(), file, options)
      const shown = options?.requireShownForResult
        ? Promise.withResolvers<string | undefined>()
        : undefined
      const onShown = shown
        ? (result: EditorOpenResult | null) => shown.resolve(result?.fileId)
        : undefined
      if (!candidates) {
        const opened = open(file, options, null, onShown, undefined, isCurrentRequest)
        return shown?.promise ?? opened.fileId
      }
      const request = Symbol()
      if (selects) {
        pendingOpens.set(workspaceId, request)
      }
      const start = get()
      const preview = resolveEditorPreviewIntent(start, options?.preview)
      const targetGroupId = resolveEditorOpenTargetGroupId(
        start,
        workspaceId,
        options?.targetGroupId
      )
      const group = start.activeGroupIdByWorktree[workspaceId]
      const activeTab = start.getActiveTab(workspaceId)?.id
      const activeFile = start.activeFileIdByWorktree[workspaceId]
      const activeType = start.activeTabTypeByWorktree[workspaceId]
      const activeWorktree = start.activeWorktreeId
      const stillSelecting = () => {
        const current = get()
        return (
          selects &&
          pendingOpens.get(workspaceId) === request &&
          current.activeFileIdByWorktree[workspaceId] === activeFile &&
          current.activeTabTypeByWorktree[workspaceId] === activeType &&
          current.activeGroupIdByWorktree[workspaceId] === group &&
          (current.activeWorktreeId === activeWorktree ||
            current.activeWorktreeId === workspaceId) &&
          current.getActiveTab(workspaceId)?.id === activeTab
        )
      }
      const verifying = findEditorFileAlias(
        file,
        candidates,
        () => !preview || stillSelecting(),
        isStillOpen
      )
      return verifying.then((alias) => {
        const background = !stillSelecting()
        if (pendingOpens.get(workspaceId) === request) {
          pendingOpens.delete(workspaceId)
        }
        // A delayed open must not replace the preview or focus the editor after the user moved on.
        if ((preview && background) || isCurrentRequest?.() === false) {
          return undefined
        }
        const placement: OpenFileOptions = {
          ...options,
          targetGroupId: get().groupsByWorktree[workspaceId]?.some(
            (group) => group.id === targetGroupId
          )
            ? targetGroupId
            : undefined,
          ...(background ? { selection: 'none', focusEditor: false, preview: false } : {})
        }
        const opened = open(file, placement, null, onShown, alias, isCurrentRequest)
        if (background && !preview) {
          get().makePreviewFilePermanent(opened.fileId, opened.result?.viewStateId)
        }
        return background && options?.requireSelectionForResult
          ? undefined
          : (shown?.promise ?? opened.fileId)
      })
    },
    openFileForLink: (file, options, intent, onShown, isCurrentRequest) => {
      const workspaceId = options?.placementWorkspaceId ?? file.worktreeId
      pendingOpens.delete(workspaceId)
      const candidates = editorFileAliasCandidates(get(), file, options)
      const show = (alias?: OpenFile) =>
        open(
          file,
          { ...options, focusEditor: true },
          intent,
          (result, fileIdElsewhere) => {
            // Why: created and reused views must land identically; creating in another group leaves focus behind.
            if (result) {
              get().focusGroup?.(file.worktreeId, result.groupId)
            }
            onShown?.(result, fileIdElsewhere)
          },
          alias
        ).result
      if (!candidates) {
        return show()
      }
      const request = Symbol()
      pendingOpens.set(workspaceId, request)
      const isCurrent = () =>
        pendingOpens.get(workspaceId) === request && (isCurrentRequest?.() ?? true)
      return findEditorFileAlias(file, candidates, isCurrent, isStillOpen).then((alias) => {
        const current = isCurrent()
        if (pendingOpens.get(workspaceId) === request) {
          pendingOpens.delete(workspaceId)
        }
        return current ? show(alias) : undefined
      })
    }
  }
}

import { editorPlacementIntent } from '../tabs/editor-placement-intent'
import { openWorkspaceEditorItem } from '../tabs/workspace-editor-item'
import { editorTabContentTypeForMode } from '../tabs/editor-tab-content-type'
import { isLiveLinkOpenGroup as isLiveEditorOpenGroup } from '../../../../lib/links/placement/link-open-intent'
import { EDITOR_FOCUS_REQUEST_TTL_MS } from '../types/pending-editor-reveal'
import { takeNextEditorFocusRequestToken } from '../focus/editor-focus-reveal'
import { applyOpenFileToState } from './open-file-apply'
import type { OpenFileApplyScratch } from './open-file-apply'
import {
  afterPendingTab,
  pendingTabGroupId
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import type { EditorSlice } from '../types/editor-slice'
import type { OpenFile } from '../types/open-file'
import type { OpenFileOptions } from '../types/editor-files-slice'
import type { EditorOpenLinkIntent, EditorOpenResult } from '../types/editor-open-link-intent'
import { resolveEditorPreviewIntent } from '../tabs/editor-preview-tab-setting'
import { resolveEditorOpenTargetGroupId } from '../tabs/editor-open-target-group'
import { editorFileAliasCandidates, findEditorFileAlias } from './local-editor-file-alias'
import type { AppStoreGet, AppStoreSet } from '../../../types'

export function createOpenFileAction(
  set: AppStoreSet,
  get: AppStoreGet
): Pick<EditorSlice, 'openFile' | 'openFileForLink'> {
  let openFocusSequence = 0
  const latestNonFocusSelectingOpenSeqByWorkspace = new Map<string, number>()

  const open = (
    file: Omit<OpenFile, 'id' | 'isDirty'>,
    options: OpenFileOptions | undefined,
    linkIntent: EditorOpenLinkIntent | null,
    /** The view once it is drawn; null when none was. */
    onShown?: (result: EditorOpenResult | null) => void,
    alias?: OpenFile
  ): { fileId: string; result: EditorOpenResult | null } => {
    const openSeq = ++openFocusSequence
    const editorItemWorktreeId = options?.placementWorkspaceId ?? file.worktreeId
    const intent = editorPlacementIntent(get, editorItemWorktreeId)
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
      const isForegroundNonFocusOpen = !options?.focusEditor && options?.selection !== 'none'
      if (isForegroundNonFocusOpen) {
        latestNonFocusSelectingOpenSeqByWorkspace.set(editorItemWorktreeId, openSeq)
      }
      // Why: a heading anchor belongs to the link open that armed it after this; a later open must not jump to it.
      // Likewise, a foreground non-focus open (e.g. Explorer preview) supersedes any earlier unconsumed focus handoff in that workspace.
      return {
        ...patch,
        pendingMarkdownAnchor: null,
        ...(isForegroundNonFocusOpen &&
        s.pendingEditorFocusRequest !== null &&
        s.pendingEditorFocusRequest.worktreeId === editorItemWorktreeId
          ? { pendingEditorFocusRequest: null }
          : {})
      }
    })
    if (scratch.refused) {
      intent.finish(null)
      return { fileId: scratch.editorItemFileId, result: null }
    }
    // Why: a reentrant update may remove the chosen group after selection; never recreate it.
    if (
      linkIntent &&
      scratch.editorItemTargetGroupId &&
      !isLiveEditorOpenGroup(get(), editorItemWorktreeId, scratch.editorItemTargetGroupId)
    ) {
      intent.finish(null)
      return { fileId: scratch.editorItemFileId, result: null }
    }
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
          options?.groupIndex
        )
      ) ?? scratch.editorItemFileId
    const settled: { ran: boolean; result: EditorOpenResult | null } = { ran: false, result: null }
    // Why after: a new tab is drawn only with main's frame.
    afterPendingTab(editorItemViewStateId, (shownId) => {
      settled.ran = true
      if (shownId === null) {
        onShown?.(null)
        return
      }
      if (
        options?.focusEditor &&
        (latestNonFocusSelectingOpenSeqByWorkspace.get(editorItemWorktreeId) ?? 0) < openSeq
      ) {
        set({
          pendingEditorFocusRequest: {
            fileId: scratch.editorItemFileId,
            worktreeId: editorItemWorktreeId,
            viewStateId: shownId,
            focusedAtOpen:
              typeof document === 'undefined' || !document.activeElement
                ? null
                : new WeakRef(document.activeElement),
            expiresAt: Date.now() + EDITOR_FOCUS_REQUEST_TTL_MS,
            token: takeNextEditorFocusRequestToken()
          }
        })
      }
      // Why: openWorkspaceEditorItem falls back to the file id when no tab exists; that is not a view.
      const view = (get().unifiedTabsByWorktree?.[editorItemWorktreeId] ?? []).find(
        (tab) => tab.id === shownId && tab.entityId === scratch.editorItemFileId
      )
      settled.result = view
        ? { fileId: scratch.editorItemFileId, viewStateId: view.id, groupId: view.groupId }
        : null
      onShown?.(settled.result)
    })
    // A tab main has yet to draw: the view the window proposed, shown once its frame is in.
    const proposedGroupId =
      pendingTabGroupId(editorItemViewStateId) ?? scratch.editorItemTargetGroupId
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
    openFile: (file, options) => {
      const workspaceId = options?.placementWorkspaceId ?? file.worktreeId
      const selects = options?.selection !== 'none'
      if (selects) {
        pendingOpens.delete(workspaceId)
      }
      const candidates = editorFileAliasCandidates(get(), file, options)
      if (!candidates) {
        return open(file, options, null).fileId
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
        if (preview && background) {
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
        const opened = open(file, placement, null, undefined, alias)
        if (background && !preview) {
          get().makePreviewFilePermanent(opened.fileId, opened.result?.viewStateId)
        }
        return background && options?.requireSelectionForResult ? undefined : opened.fileId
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
          (result) => {
            // Why: created and reused views must land identically; creating in another group leaves focus behind.
            if (result) {
              get().focusGroup?.(file.worktreeId, result.groupId)
            }
            onShown?.(result)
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

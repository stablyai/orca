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
  isPendingTab,
  pendingTabGroupId
} from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { ownsGlobalSelection } from '../../../workspaces/selection/global-selection-owner'
import { buildEditorActiveResult } from '../tabs/editor-open-target-group'
import type { EditorGet, EditorSet } from '../types/editor-set-get'
import type { EditorSlice } from '../types/editor-slice'
import type { OpenFile } from '../types/open-file'
import type { OpenFileOptions } from '../types/editor-files-slice'
import type { EditorOpenLinkIntent, EditorOpenResult } from '../types/editor-open-link-intent'

export function createOpenFileAction(
  set: EditorSet,
  get: EditorGet
): Pick<EditorSlice, 'openFile' | 'openFileForLink'> {
  const open = (
    file: Omit<OpenFile, 'id' | 'isDirty'>,
    options: OpenFileOptions | undefined,
    linkIntent: EditorOpenLinkIntent | null,
    /** The view once it is drawn; null when none was. */
    onShown?: (result: EditorOpenResult | null) => void,
    canSelect?: () => boolean
  ): { fileId: string; result: EditorOpenResult | null } => {
    const editorItemWorktreeId = options?.placementWorkspaceId ?? file.worktreeId
    const intent = editorPlacementIntent(get, editorItemWorktreeId)
    const scratch: OpenFileApplyScratch = {
      editorItemFileId: file.filePath,
      editorItemTargetGroupId: options?.targetGroupId,
      editorItemIsPreview: false,
      refused: false
    }
    set((s) => {
      const patch = applyOpenFileToState(s, file, options, scratch, linkIntent)
      if (scratch.refused) {
        return patch
      }
      intent.register(scratch.editorItemFileId)
      // Why: a heading anchor belongs to the link open that armed it after this; a later open must not jump to it.
      return { ...patch, pendingMarkdownAnchor: null }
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
    const tabsBefore = canSelect
      ? (get().unifiedTabsByWorktree?.[editorItemWorktreeId] ?? [])
      : undefined
    const editorItemViewStateId =
      intent.finish(() =>
        openWorkspaceEditorItem(
          get(),
          scratch.editorItemFileId,
          editorItemWorktreeId,
          file.relativePath,
          editorTabContentTypeForMode(file.mode),
          scratch.editorItemIsPreview,
          scratch.editorItemTargetGroupId,
          options?.selection,
          options?.groupIndex
        )
      ) ?? scratch.editorItemFileId
    const isSyncRendererReuse =
      Boolean(tabsBefore?.some((tab) => tab.id === editorItemViewStateId)) &&
      !isPendingTab(editorItemViewStateId)
    const settled: { ran: boolean; result: EditorOpenResult | null } = { ran: false, result: null }
    // Why after: a layout-owner build draws a new tab only with main's frame; today's is drawn already.
    afterPendingTab(editorItemViewStateId, (shownId) => {
      settled.ran = true
      if (shownId === null || canSelect?.() === false) {
        onShown?.(null)
        return
      }
      // Why: openWorkspaceEditorItem falls back to the file id when no tab exists; that is not a view.
      const view = (get().unifiedTabsByWorktree?.[editorItemWorktreeId] ?? []).find(
        (tab) => tab.id === shownId && tab.entityId === scratch.editorItemFileId
      )
      if (canSelect && !view) {
        onShown?.(null)
        return
      }
      const focusRequest = (viewStateId: string) => ({
        fileId: scratch.editorItemFileId,
        worktreeId: editorItemWorktreeId,
        viewStateId,
        focusedAtOpen:
          typeof document === 'undefined' || !document.activeElement
            ? null
            : new WeakRef(document.activeElement),
        expiresAt: Date.now() + EDITOR_FOCUS_REQUEST_TTL_MS,
        token: takeNextEditorFocusRequestToken()
      })
      if (canSelect && view) {
        get().activateTab?.(view.id, {
          worktreeId: editorItemWorktreeId,
          preservePreview: isSyncRendererReuse ? scratch.editorItemIsPreview : true
        })
        if (!ownsGlobalSelection(get(), editorItemWorktreeId) || options?.focusEditor) {
          set((s) => ({
            ...(!ownsGlobalSelection(s, editorItemWorktreeId)
              ? buildEditorActiveResult(s, editorItemWorktreeId, scratch.editorItemFileId)
              : {}),
            ...(options?.focusEditor ? { pendingEditorFocusRequest: focusRequest(view.id) } : {})
          }))
        }
      } else if (options?.focusEditor) {
        set({ pendingEditorFocusRequest: focusRequest(shownId) })
      }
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

  return {
    openFile: (file, options) => open(file, options, null).fileId,
    openFileForLink: (file, options, intent, onShown, canSelect) => {
      const targetWorktreeId = options?.placementWorkspaceId ?? file.worktreeId
      return open(
        file,
        { ...options, focusEditor: true, ...(canSelect ? { selection: 'none' } : {}) },
        intent,
        (result) => {
          // Why: created and reused views must land identically; creating in another group leaves focus behind.
          if (result) {
            get().focusGroup?.(targetWorktreeId, result.groupId)
          }
          onShown?.(result)
        },
        canSelect
      ).result
    }
  }
}

import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { lineRevealNeedsSourceView } from '@/lib/editor/view-state/markdown-view-modes'
import { useAppStore } from '@/store/index'
import { scheduleEditorLineReveal } from '@/store/slices/editor/focus/editor-focus-reveal'
import { isLiveLinkOpenGroup as isLiveEditorOpenGroup } from '@/lib/links/placement/link-open-intent'
import { flashRevealedEditorView } from '@/components/tab-group/editor-reveal/editor-reveal-flash'
import type { OpenFile } from '@/store/slices/editor/types/open-file'
import type {
  EditorOpenLinkIntent,
  EditorOpenResult
} from '@/store/slices/editor/types/editor-open-link-intent'
import type { ExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { requestPdfPage } from '@/lib/editor/pdf/pdf-page-request'
import type { PdfReaderIntent } from '@/lib/editor/pdf/pdf-reader-intent'
import type { createOwnedPdfPageClaim } from '@/lib/editor/pdf/pdf-owner-page-claim'

/** An explicit group request may only end in an editor in the scope it was captured from. */
export function isExplicitEditorScopeKept(
  intent: EditorOpenLinkIntent | null,
  worktreeId: string,
  executionHostId: ExecutionHostId,
  clientLocal: boolean
): boolean {
  if (!intent?.targetGroupId || intent.workspaceId !== worktreeId || clientLocal) {
    return false
  }
  return (
    (intent.hostId === null || executionHostId === intent.hostId) &&
    isLiveEditorOpenGroup(useAppStore.getState(), worktreeId, intent.targetGroupId)
  )
}

/** The returned view still exists where the open put it, showing the same document. */
function isOpenedEditorViewCurrent(worktreeId: string, opened: EditorOpenResult): boolean {
  return (useAppStore.getState().unifiedTabsByWorktree?.[worktreeId] ?? []).some(
    (tab) =>
      tab.id === opened.viewStateId &&
      tab.groupId === opened.groupId &&
      tab.entityId === opened.fileId
  )
}

/** Opens a resolved link target beside its source, then reveals its line in exactly that view. */
export function openLinkedFileInEditor(
  file: Omit<OpenFile, 'id' | 'isDirty' | 'language' | 'mode'>,
  intent: EditorOpenLinkIntent | null,
  position: {
    line: number | null
    column: number | null
    pdfPage?: number
    pdfPageClaim?: ReturnType<typeof createOwnedPdfPageClaim>
  },
  isCurrentRequest: () => boolean,
  pdfReaderIntent?: PdfReaderIntent
) {
  const language = detectLanguage(file.filePath)
  const existingViews = useAppStore.getState().unifiedTabsByWorktree?.[file.worktreeId] ?? []
  // Why on shown: a new view is drawn only with main's frame.
  const reveal = (shown: EditorOpenResult | null, fileIdElsewhere?: string): void => {
    if (!shown) {
      pdfReaderIntent?.dispose()
      if (fileIdElsewhere && position.line !== null && isCurrentRequest()) {
        scheduleEditorLineReveal(
          useAppStore.getState,
          file.filePath,
          position.line,
          position.column ?? 1,
          fileIdElsewhere,
          { canApply: isCurrentRequest }
        )
      }
      return
    }
    // Why: a link to an already-active tab otherwise changes nothing on screen.
    if (
      isCurrentRequest() &&
      existingViews.some((tab) => tab.id === shown.viewStateId && tab.entityId === shown.fileId)
    ) {
      flashRevealedEditorView(shown.viewStateId)
    }
    const readerMoved = pdfReaderIntent?.hasMoved(shown.fileId, shown.viewStateId) ?? false
    const willRequestPage =
      position.pdfPage &&
      isCurrentRequest() &&
      !readerMoved &&
      position.pdfPageClaim?.isClaimValid() !== false
    if (willRequestPage) {
      pdfReaderIntent?.transferCleanup()
    }
    pdfReaderIntent?.dispose()
    if (willRequestPage && position.pdfPage) {
      const openedFile = useAppStore.getState().openFiles.find((entry) => entry.id === shown.fileId)
      requestPdfPage({
        fileId: shown.fileId,
        viewStateId: shown.viewStateId,
        page: position.pdfPage,
        ...position.pdfPageClaim,
        reloadNonce: openedFile?.isDirty ? undefined : openedFile?.fileContentReloadNonce,
        canApply: () => isCurrentRequest() && isOpenedEditorViewCurrent(file.worktreeId, shown)
      })
    }
    if (position.line === null || !isCurrentRequest()) {
      return
    }
    if (lineRevealNeedsSourceView(file.filePath, language)) {
      useAppStore.getState().setMarkdownViewMode(shown.fileId, 'source')
    }
    // Reveal only in this view; other document views keep their cursors, and later clicks supersede this request.
    scheduleEditorLineReveal(
      useAppStore.getState,
      file.filePath,
      position.line,
      position.column ?? 1,
      shown.fileId,
      {
        viewStateId: shown.viewStateId,
        canApply: () => isCurrentRequest() && isOpenedEditorViewCurrent(file.worktreeId, shown)
      }
    )
  }
  return useAppStore
    .getState()
    .openFileForLink(
      { ...file, language, mode: 'edit' },
      { forceContentReload: true },
      intent,
      reveal,
      isCurrentRequest
    )
}

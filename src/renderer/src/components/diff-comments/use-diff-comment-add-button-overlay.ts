import { useEffect } from 'react'
import type { MutableRefObject } from 'react'
import type { editor as monacoEditor } from 'monaco-editor'
import {
  installDiffCommentAddButtonOverlay,
  type DiffCommentAddButtonOverlayHandle
} from './diff-comment-add-button-overlay'
import type { DiffCommentLineRange } from './diff-comment-line-range'

type UseDiffCommentAddButtonOverlayArgs = {
  editor: monacoEditor.ICodeEditor | null
  monacoModelIdentity?: string
  showAddButton: boolean
  addButtonLabel: string
  commentableLineSet: Set<number> | null
  hoverLineRef: MutableRefObject<number | null>
  overlayRef: MutableRefObject<DiffCommentAddButtonOverlayHandle | null>
  pendingCommentRangeRef: MutableRefObject<DiffCommentLineRange | null>
  onAddCommentClickRef: Parameters<
    typeof installDiffCommentAddButtonOverlay
  >[0]['onAddCommentClickRef']
}

export function useDiffCommentAddButtonOverlay({
  editor,
  monacoModelIdentity,
  showAddButton,
  addButtonLabel,
  commentableLineSet,
  hoverLineRef,
  overlayRef,
  pendingCommentRangeRef,
  onAddCommentClickRef
}: UseDiffCommentAddButtonOverlayArgs): void {
  useEffect(() => {
    if (!editor || !showAddButton) {
      return
    }

    const editorDomNode = editor.getDomNode()
    if (!editorDomNode) {
      return
    }

    const overlay = installDiffCommentAddButtonOverlay({
      editor,
      editorDomNode,
      addButtonLabel,
      commentableLineSet,
      hoverLineRef,
      onAddCommentClickRef
    })
    overlayRef.current = overlay
    overlay.setPendingRange(pendingCommentRangeRef.current)
    return () => {
      overlayRef.current = null
      overlay.dispose()
    }
  }, [
    addButtonLabel,
    commentableLineSet,
    editor,
    monacoModelIdentity,
    onAddCommentClickRef,
    overlayRef,
    pendingCommentRangeRef,
    hoverLineRef,
    showAddButton
  ])
}

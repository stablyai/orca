import { useEffect, type RefObject } from 'react'
import type { Editor } from '@tiptap/react'
import { richMarkdownAnnotationHighlightPluginKey } from './rich-markdown-annotation-highlight'
import {
  getRichMarkdownAnnotationHighlightRanges,
  type RichMarkdownSelectionPointerAnchor
} from './rich-markdown-review-annotations'
import type { DiffComment } from '#shared/file-review/diff-comment-types'

// Why: wait out a potential third click so a double-click doesn't flash a 1-word button before paragraph select.
const DOUBLE_CLICK_SETTLE_MS = 250

type UseRichMarkdownReviewEditorEffectsOptions = {
  beginPointerSelection?: () => void
  canAnnotateRichMarkdown: boolean
  content: string
  editor: Editor | null
  finishPointerSelection?: (
    editor: Editor,
    anchor: RichMarkdownSelectionPointerAnchor | null,
    settleDelayMs?: number
  ) => void
  markdownComments: DiffComment[]
  markdownSourceLineOffset: number
  reopenKeptAnnotation: (editor: Editor) => void
  resetPointerAnchor?: () => void
  scrollContainerRef: RefObject<HTMLDivElement | null>
  syncAnnotationTarget: (editor: Editor) => void
}

export function useRichMarkdownReviewEditorEffects({
  beginPointerSelection,
  canAnnotateRichMarkdown,
  content,
  editor,
  finishPointerSelection,
  markdownComments,
  markdownSourceLineOffset,
  reopenKeptAnnotation,
  resetPointerAnchor,
  scrollContainerRef,
  syncAnnotationTarget
}: UseRichMarkdownReviewEditorEffectsOptions): void {
  useEffect(() => {
    if (editor && canAnnotateRichMarkdown) {
      reopenKeptAnnotation(editor)
    }
  }, [canAnnotateRichMarkdown, editor, reopenKeptAnnotation])

  useEffect(() => {
    if (!editor || !canAnnotateRichMarkdown) {
      return
    }
    const noteRanges = getRichMarkdownAnnotationHighlightRanges(
      editor,
      markdownComments,
      markdownSourceLineOffset
    )
    editor.view.dispatch(
      editor.state.tr.setMeta(richMarkdownAnnotationHighlightPluginKey, { noteRanges })
    )
  }, [canAnnotateRichMarkdown, content, editor, markdownComments, markdownSourceLineOffset])

  useEffect(() => {
    if (!editor) {
      return
    }
    const container = scrollContainerRef.current
    if (!container) {
      return
    }
    const update = (): void => {
      resetPointerAnchor?.()
      syncAnnotationTarget(editor)
    }
    const onPointerDown = (event: PointerEvent): void => {
      if (event.button !== 0 || event.pointerType === 'touch') {
        return
      }
      // Native scrollbar presses swallow mouseup without firing pointercancel or scroll at bounds.
      if (
        event.target === container &&
        (event.offsetX >= container.clientWidth || event.offsetY >= container.clientHeight)
      ) {
        return
      }
      if (
        event.target instanceof Element &&
        event.target.closest('.rich-markdown-comment-add-btn, .orca-diff-comment-popover')
      ) {
        return
      }
      beginPointerSelection?.()
    }
    const onMouseUp = (event: MouseEvent): void => {
      if (event.button !== 0) {
        return
      }
      if (
        event.target instanceof Element &&
        event.target.closest('.rich-markdown-comment-add-btn, .orca-diff-comment-popover')
      ) {
        return
      }
      finishPointerSelection?.(
        editor,
        { x: event.clientX, y: event.clientY, detail: event.detail },
        event.detail === 2 ? DOUBLE_CLICK_SETTLE_MS : 0
      )
    }
    const onPointerCancel = (): void => finishPointerSelection?.(editor, null)
    const onKeyDown = (): void => resetPointerAnchor?.()

    container.addEventListener('pointerdown', onPointerDown, true)
    container.addEventListener('keydown', onKeyDown, true)
    container.addEventListener('scroll', update, { passive: true })
    window.addEventListener('mouseup', onMouseUp)
    window.addEventListener('pointercancel', onPointerCancel)
    window.addEventListener('blur', onPointerCancel)
    window.addEventListener('resize', update)
    return () => {
      container.removeEventListener('pointerdown', onPointerDown, true)
      container.removeEventListener('keydown', onKeyDown, true)
      container.removeEventListener('scroll', update)
      window.removeEventListener('mouseup', onMouseUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      window.removeEventListener('blur', onPointerCancel)
      window.removeEventListener('resize', update)
    }
  }, [
    beginPointerSelection,
    editor,
    finishPointerSelection,
    resetPointerAnchor,
    scrollContainerRef,
    syncAnnotationTarget
  ])
}

import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { Editor, EditorEvents } from '@tiptap/core'
import { passageAfterTransactions } from '../document/rich-markdown-changed-ranges'
import type { RichMarkdownAnnotationHighlightRange } from './rich-markdown-annotation-highlight'
import {
  getRichMarkdownTargetAt,
  type RichMarkdownAnnotationTarget
} from './rich-markdown-review-annotations'

/** Carries the passage of an open note along with edits and reloads. The returned function gives the target where the
 *  passage is now; once its words are deleted or changed, that is the place it had when the note was opened. */
export function useNotedPassage(
  editorRef: RefObject<Editor | null>,
  target: RichMarkdownAnnotationTarget | null
): (noted: RichMarkdownAnnotationTarget) => RichMarkdownAnnotationTarget {
  const rangeRef = useRef<RichMarkdownAnnotationHighlightRange | null>(null)
  const from = target?.from
  const to = target?.to
  useEffect(() => {
    const editor = editorRef.current
    if (!editor || from === undefined || to === undefined) {
      return
    }
    rangeRef.current = { from, to }
    const follow = ({ transaction, appendedTransactions }: EditorEvents['transaction']): void => {
      if (rangeRef.current) {
        rangeRef.current = passageAfterTransactions(
          [transaction, ...appendedTransactions],
          rangeRef.current
        )
      }
    }
    editor.on('transaction', follow)
    return () => {
      editor.off('transaction', follow)
    }
  }, [editorRef, from, to])

  return useCallback(
    (noted) => {
      const editor = editorRef.current
      return editor && !editor.isDestroyed && rangeRef.current
        ? getRichMarkdownTargetAt(editor, noted, rangeRef.current)
        : noted
    },
    [editorRef]
  )
}

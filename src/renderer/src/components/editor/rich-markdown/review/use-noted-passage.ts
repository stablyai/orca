import { useCallback, useEffect, useRef, type RefObject } from 'react'
import type { Editor, EditorEvents } from '@tiptap/core'
import { positionAfterTransactions } from '../document/rich-markdown-changed-ranges'
import type { RichMarkdownAnnotationHighlightRange } from './rich-markdown-annotation-highlight'
import {
  getRichMarkdownTargetAt,
  type RichMarkdownAnnotationTarget
} from './rich-markdown-review-annotations'

/** Carries the passage of an open note along with edits and reloads. The returned function gives the target where the
 *  passage is now; a passage that was deleted keeps the place it had when the note was opened. */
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
        const transactions = [transaction, ...appendedTransactions]
        const moved = {
          from: positionAfterTransactions(transactions, rangeRef.current.from, 1),
          to: positionAfterTransactions(transactions, rangeRef.current.to, -1)
        }
        rangeRef.current = moved.from < moved.to ? moved : null
      }
    }
    editor.on('transaction', follow)
    return () => {
      editor.off('transaction', follow)
      rangeRef.current = null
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

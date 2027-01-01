import { useCallback, useEffect, useRef, type MutableRefObject, type RefObject } from 'react'
import type { Editor } from '@tiptap/react'
import { takesTyping } from '@/lib/text-input/focus/takes-typing'
import type { DiffCommentOwner } from '@/store/slices/diff-comments/diff-comment-owner'
import {
  getRichMarkdownAnnotationTargetForAnchor,
  type RichMarkdownAnnotationTarget
} from './rich-markdown-review-annotations'

/** What a leaving rich editor keeps of an open note: where it goes, whose copy, the text so far, and
 *  whether that was being typed rather than the document. */
type KeptRichMarkdownNote = Pick<
  RichMarkdownAnnotationTarget,
  'lineNumber' | 'startLine' | 'selectedText'
> & { owner: DiffCommentOwner | null; body: string; inUse: boolean }

// Session memory, like the diff view's unmounted drafts: one note per rich view, so two splits keep their own.
const keptNotes = new Map<string, KeptRichMarkdownNote>()
const MAX_HELD_VIEWS = 50

function keepNote(viewKey: string, note: KeptRichMarkdownNote): void {
  if (!note.body.trim()) {
    return
  }
  keptNotes.delete(viewKey)
  keptNotes.set(viewKey, note)
  const [oldest] = keptNotes.keys()
  if (keptNotes.size > MAX_HELD_VIEWS && oldest !== undefined) {
    keptNotes.delete(oldest)
  }
}

/** Keeps the note a leaving rich view has open and gives it once to the next editor of that view. */
export function useUnmountedRichMarkdownNote(args: {
  viewKey: string
  rootRef: RefObject<HTMLElement | null>
  popoverRef: RefObject<RichMarkdownAnnotationTarget | null>
  ownerRef: MutableRefObject<DiffCommentOwner | null>
  show: (editor: Editor, target: RichMarkdownAnnotationTarget) => void
}) {
  const { viewKey, rootRef, popoverRef, ownerRef, show } = args
  const bodyRef = useRef('')
  // A note being saved is on its way; a view that leaves meanwhile does not keep it.
  const savingRef = useRef(false)
  const inUseRef = useRef(false)
  const unmountedRef = useRef(false)
  useEffect(() => {
    unmountedRef.current = false
    return () => {
      unmountedRef.current = true
    }
  }, [])

  // Pressing a tab takes the focus before the view leaves, so what was used last here is noted as it happens.
  useEffect(() => {
    const root = rootRef.current
    const onFocusIn = ({ target }: FocusEvent): void => {
      if (target instanceof HTMLElement && takesTyping(target)) {
        inUseRef.current = target.closest('.orca-diff-comment-popover') !== null
      }
    }
    root?.addEventListener('focusin', onFocusIn)
    return () => root?.removeEventListener('focusin', onFocusIn)
  }, [rootRef])

  // Like the selection, an open note leaves with its view; a new key on a mounted editor moves nothing.
  useEffect(
    () => () => {
      const popover = popoverRef.current
      if (unmountedRef.current && popover && !savingRef.current) {
        const { lineNumber, startLine, selectedText } = popover
        const owner = ownerRef.current
        keepNote(viewKey, {
          lineNumber,
          startLine,
          selectedText,
          owner,
          body: bodyRef.current,
          inUse: inUseRef.current
        })
      }
    },
    [ownerRef, popoverRef, viewKey]
  )

  // The kept note reopens on its text if that is still there; the copy it was typed for stays its owner.
  const reopen = useCallback(
    (editor: Editor): void => {
      // A mounted view owns its open note, so the copy a development double effect pass kept goes.
      if (popoverRef.current) {
        keptNotes.delete(viewKey)
      }
      const root = rootRef.current
      const kept = keptNotes.get(viewKey)
      if (!root || popoverRef.current || !kept) {
        return
      }
      // Handed over once, so no second editor can show or submit it too.
      keptNotes.delete(viewKey)
      bodyRef.current = kept.body
      const target = getRichMarkdownAnnotationTargetForAnchor(editor, root, kept)
      show(editor, { ...target, body: kept.body, inUse: kept.inUse })
      ownerRef.current = kept.owner
    },
    [ownerRef, popoverRef, rootRef, show, viewKey]
  )

  return {
    setSaving: useCallback((saving: boolean): void => {
      savingRef.current = saving
    }, []),
    onBodyChange: useCallback((body: string): void => {
      bodyRef.current = body
    }, []),
    reopen
  }
}

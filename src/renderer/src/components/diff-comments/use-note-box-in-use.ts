import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from 'react'
import { takesTyping } from '@/lib/text-input/focus/takes-typing'
import { hasUnsentReviewText } from '@/lib/source-control/review/comments/use-unsent-review-text'
import {
  lastUsedNoteEditKey,
  leaveLastUsedNoteBox,
  takeInterruptedNoteEditCaret,
  trackLastUsedNoteBox
} from './note-edit-focus'

// The note in use when a Markdown view left, until the file is typed in again in that pane, as Rich or Source.
const notesLeftInUse = new Map<string, { editKey: string; paneFileKey: string }>()

function forgetNotesLeftInUse(paneFileKey: string): void {
  for (const [viewKey, note] of notesLeftInUse) {
    if (note.paneFileKey === paneFileKey) {
      notesLeftInUse.delete(viewKey)
      takeInterruptedNoteEditCaret(note.editKey)
    }
  }
}

/** Whether the keyboard belongs to a saved note of this returning view, not to its document. */
export function wasViewLeftInSavedNote(viewKey: string): boolean {
  const note = notesLeftInUse.get(viewKey)
  return note !== undefined && hasUnsentReviewText(note.editKey)
}

/** Whether the box for a new note over a document was typed in last, rather than the document. Pressing a tab takes the
 *  focus before the view leaves, so this is noted as it happens. */
export function useNoteBoxInUseRef(
  rootRef: RefObject<HTMLElement | null>,
  viewKey: string,
  paneFileKey: string
): RefObject<boolean> {
  const inUseRef = useRef(false)
  const forgetNotes = useEffectEvent(() => forgetNotesLeftInUse(paneFileKey))
  const keepNote = useEffectEvent((editKey: string) => {
    notesLeftInUse.set(viewKey, { editKey, paneFileKey })
  })
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) {
      return
    }
    const onFocusIn = ({ target }: FocusEvent): void => {
      if (target instanceof HTMLElement && takesTyping(target)) {
        inUseRef.current = target.closest('.orca-diff-comment-popover') !== null
        forgetNotes()
      }
    }
    root.addEventListener('focusin', onFocusIn)
    trackLastUsedNoteBox(root)
    return () => {
      root.removeEventListener('focusin', onFocusIn)
      const editKey = lastUsedNoteEditKey(root)
      if (leaveLastUsedNoteBox(root) && editKey !== undefined) {
        keepNote(editKey)
      }
    }
  }, [rootRef])
  return inUseRef
}

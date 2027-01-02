import { useEffectEvent, useLayoutEffect, useRef, type RefObject } from 'react'
import { takesTyping } from '@/lib/text-input/focus/takes-typing'
import { leaveLastUsedNoteBox, trackLastUsedNoteBox } from './note-edit-focus'

// Markdown views left while a saved note was being changed, until something in them is typed in again.
const viewsLeftInSavedNote = new Set<string>()

/** Whether the keyboard belongs to a saved note of this returning view, not to its document. */
export function wasViewLeftInSavedNote(viewKey: string): boolean {
  return viewsLeftInSavedNote.has(viewKey)
}

/** Whether the box for a new note over a document was typed in last, rather than the document. Pressing a tab takes the
 *  focus before the view leaves, so this is noted as it happens. */
export function useNoteBoxInUseRef(
  rootRef: RefObject<HTMLElement | null>,
  viewKey: string
): RefObject<boolean> {
  const inUseRef = useRef(false)
  const currentViewKey = useEffectEvent(() => viewKey)
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) {
      return
    }
    const onFocusIn = ({ target }: FocusEvent): void => {
      if (target instanceof HTMLElement && takesTyping(target)) {
        inUseRef.current = target.closest('.orca-diff-comment-popover') !== null
        viewsLeftInSavedNote.delete(currentViewKey())
      }
    }
    root.addEventListener('focusin', onFocusIn)
    trackLastUsedNoteBox(root)
    return () => {
      root.removeEventListener('focusin', onFocusIn)
      if (leaveLastUsedNoteBox(root)) {
        viewsLeftInSavedNote.add(currentViewKey())
      }
    }
  }, [rootRef])
  return inUseRef
}

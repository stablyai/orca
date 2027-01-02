import { useLayoutEffect, useRef, type RefObject } from 'react'
import { takesTyping } from '@/lib/text-input/focus/takes-typing'
import { leaveLastUsedNoteBox, trackLastUsedNoteBox } from './note-edit-focus'

/** Whether the box for a new note over a document was typed in last, rather than the document. Pressing a tab takes
 *  the focus before the view leaves, so this is noted as it happens. The box of a saved note takes its focus back
 *  by itself, once it is told that it was left in use. */
export function useNoteBoxInUseRef(rootRef: RefObject<HTMLElement | null>): RefObject<boolean> {
  const inUseRef = useRef(false)
  useLayoutEffect(() => {
    const root = rootRef.current
    if (!root) {
      return
    }
    const onFocusIn = ({ target }: FocusEvent): void => {
      if (target instanceof HTMLElement && takesTyping(target)) {
        inUseRef.current = target.closest('.orca-diff-comment-popover') !== null
      }
    }
    root.addEventListener('focusin', onFocusIn)
    trackLastUsedNoteBox(root)
    return () => {
      root.removeEventListener('focusin', onFocusIn)
      leaveLastUsedNoteBox(root)
    }
  }, [rootRef])
  return inUseRef
}

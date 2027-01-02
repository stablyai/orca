import { useEffect, useRef, type RefObject } from 'react'
import { takesTyping } from '@/lib/text-input/focus/takes-typing'

/** Whether the note box over a document was typed in last, rather than the document. Pressing a tab takes the
 *  focus before the view leaves, so this is noted as it happens. */
export function useNoteBoxInUseRef(rootRef: RefObject<HTMLElement | null>): RefObject<boolean> {
  const inUseRef = useRef(false)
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
  return inUseRef
}

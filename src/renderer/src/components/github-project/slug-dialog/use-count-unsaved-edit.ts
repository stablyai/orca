import { useLayoutEffect, type RefObject } from 'react'

/** Counts an edit while it is unsaved, so the sheet around it can stay open. */
export function useCountUnsavedEdit(unsaved: boolean, unsavedEditsRef: RefObject<number>): void {
  // A layout effect, so a click right after typing or Cancel reads the current count.
  useLayoutEffect(() => {
    if (!unsaved) {
      return
    }
    unsavedEditsRef.current += 1
    return () => {
      unsavedEditsRef.current -= 1
    }
  }, [unsaved, unsavedEditsRef])
}

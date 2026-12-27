import { useLayoutEffect, useRef } from 'react'

/** Dialog's initialFocus only runs on mount. When a new question replaces the subject in place, Cancel gets the focus. */
export function useReplacedDialogCancelRef(
  subject: unknown
): React.RefObject<HTMLButtonElement | null> {
  const button = useRef<HTMLButtonElement>(null)
  const previous = useRef(subject)
  useLayoutEffect(() => {
    if (previous.current != null && subject != null && previous.current !== subject) {
      button.current?.focus()
    }
    previous.current = subject
  }, [subject])
  return button
}

import type { Dispatch, RefObject, SetStateAction } from 'react'

export function flashRevealedRow(
  revealPath: string,
  setFlashingPath: Dispatch<SetStateAction<string | null>>,
  flashTimeoutRef: RefObject<number | null>
): void {
  setFlashingPath(revealPath)
  if (flashTimeoutRef.current !== null) {
    window.clearTimeout(flashTimeoutRef.current)
  }
  flashTimeoutRef.current = window.setTimeout(() => {
    setFlashingPath((current) => (current === revealPath ? null : current))
    flashTimeoutRef.current = null
  }, 2000)
}

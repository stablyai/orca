import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'
import type { FileExplorerRowProjection } from '../tree/file-explorer-row-projection'
import type { FileExplorerRevealGenerations } from './file-explorer-reveal-generations'

/** The caller owns both timers through the refs and cancels them. */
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

export function scheduleRevealScroll({
  revealPath,
  gens,
  frameRef,
  timeoutRef,
  rowProjection,
  virtualizer
}: {
  revealPath: string
  gens: FileExplorerRevealGenerations
  frameRef: RefObject<number | null>
  timeoutRef: RefObject<number | null>
  rowProjection: FileExplorerRowProjection
  virtualizer: Virtualizer<HTMLDivElement, Element>
}): void {
  // The request's own clear keeps this token; a new context or request does not.
  const scrollToken = gens.scrollToken()
  frameRef.current = requestAnimationFrame(() => {
    frameRef.current = null
    if (!gens.isScrollCurrent(scrollToken)) {
      return
    }
    timeoutRef.current = window.setTimeout(() => {
      timeoutRef.current = null
      if (!gens.isScrollCurrent(scrollToken)) {
        return
      }
      const targetIndex = rowProjection.getIndexByPath(revealPath)
      if (targetIndex !== null) {
        virtualizer.scrollToIndex(targetIndex, { align: 'center' })
      }
    }, 0)
  })
}

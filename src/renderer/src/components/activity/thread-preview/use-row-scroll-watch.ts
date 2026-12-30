import { useCallback, useEffect, useRef, type RefObject } from 'react'

/** Calls `onScroll` when something scrolls the row. The returned sync listens only while `isNeeded`,
 *  to stay off the hot path; `onScroll` must not change identity. */
export function useRowScrollWatch(
  rowRef: RefObject<HTMLElement | null>,
  isNeeded: () => boolean,
  onScroll: () => void
): () => void {
  const detachRef = useRef<(() => void) | null>(null)
  useEffect(
    () => () => {
      detachRef.current?.()
      detachRef.current = null
    },
    []
  )
  return useCallback(
    function sync() {
      if (!isNeeded()) {
        detachRef.current?.()
        detachRef.current = null
        return
      }
      const row = rowRef.current
      if (detachRef.current || !row) {
        return
      }
      const handleScroll = (event: Event): void => {
        // Scrolls inside the portaled card (or anywhere unrelated) don't move this row.
        if (event.target instanceof Node && event.target.contains(row)) {
          onScroll()
          sync()
        }
      }
      document.addEventListener('scroll', handleScroll, { capture: true, passive: true })
      detachRef.current = () =>
        document.removeEventListener('scroll', handleScroll, { capture: true })
    },
    [rowRef, isNeeded, onScroll]
  )
}

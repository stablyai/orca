import { useCallback, useRef, useState } from 'react'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'

/** Measure only the collapsed line; preserve its last clipping verdict while expanded so the toggle stays stable. */
export function useNativeChatClippedLine(
  initiallyClipped: boolean
): [clipped: boolean, measureLine: (line: HTMLElement | null) => void] {
  const [clipped, setClipped] = useState(initiallyClipped)
  const stopObservingRef = useRef<(() => void) | null>(null)
  const measureLine = useCallback((line: HTMLElement | null) => {
    stopObservingRef.current?.()
    stopObservingRef.current = null
    if (!line) {
      return
    }
    const measure = (): void => setClipped(line.scrollWidth > line.clientWidth)
    measure()
    stopObservingRef.current = observeElementResize(line, measure)
  }, [])
  return [clipped, measureLine]
}

import { useCallback, useState } from 'react'
import { type } from '../../theme/mobile-theme'

type CodeLineMetrics = {
  charWidth: number
  /** 0 until the code font has been drawn once. */
  lineHeight: number
  viewportWidth: number
}

// As last measured in this document, so the next file is drawn at its real size from its first frame.
let known: CodeLineMetrics = {
  // A monospace font's usual advance, for the very first file.
  charWidth: type.codeDense.fontSize * 0.6,
  lineHeight: 0,
  viewportWidth: 0
}

/** The code font's character width and line height, and the list's width. */
export function useCodeLineMetrics() {
  const [metrics, setMetrics] = useState(known)
  const measure = useCallback((measured: Partial<CodeLineMetrics>) => {
    known = { ...known, ...measured }
    setMetrics((shown) => {
      const next = { ...shown, ...measured }
      return next.charWidth === shown.charWidth &&
        next.lineHeight === shown.lineHeight &&
        next.viewportWidth === shown.viewportWidth
        ? shown
        : next
    })
  }, [])
  return { ...metrics, measure }
}

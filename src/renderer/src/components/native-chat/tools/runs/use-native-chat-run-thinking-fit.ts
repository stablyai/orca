import { useLayoutEffect, useRef, useState } from 'react'

/** While a quiet run says "Thinking", its sentence keeps the line count it had without it: a one-line
 *  sentence truncates instead of wrapping, so the suffix never changes the header's height. Measured
 *  once per suffix, before paint; until then the suffix waits. */
export function useNativeChatRunThinkingFit(thinking: boolean): {
  labelRef: React.RefObject<HTMLSpanElement | null>
  /** Null until measured; the suffix shows only once it is known. */
  oneLine: boolean | null
} {
  const labelRef = useRef<HTMLSpanElement>(null)
  const [oneLine, setOneLine] = useState<boolean | null>(null)
  if (!thinking && oneLine !== null) {
    setOneLine(null)
  }
  useLayoutEffect(() => {
    const label = labelRef.current
    if (!thinking || oneLine !== null || !label) {
      return
    }
    const lineHeight = Number.parseFloat(getComputedStyle(label).lineHeight)
    setOneLine(!(label.getBoundingClientRect().height > lineHeight * 1.5))
  }, [thinking, oneLine])
  return { labelRef, oneLine }
}

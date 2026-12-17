import { useLayoutEffect, useRef, useState } from 'react'

const ELLIPSIS = '…'
let measureContext: CanvasRenderingContext2D | null | undefined

/** While a quiet run says "Thinking", its sentence keeps the line count it had without it: a one-line
 *  sentence truncates instead of wrapping, so the suffix never changes the header's height. Measured
 *  once per suffix, before paint; until then the suffix waits. A truncated sentence is cut here rather
 *  than by CSS ellipsis, so its box ends at the "…" and the marks after it keep their gap. */
export function useNativeChatRunThinkingFit(
  thinking: boolean,
  label: string
): {
  labelRef: React.RefObject<HTMLSpanElement | null>
  rowRef: React.RefObject<HTMLSpanElement | null>
  /** Null until measured; the suffix shows only once it is known. */
  oneLine: boolean | null
  /** The sentence cut to fit beside the suffix, or null when it fits whole. */
  shownLabel: string | null
} {
  const labelRef = useRef<HTMLSpanElement>(null)
  const rowRef = useRef<HTMLSpanElement>(null)
  const [oneLine, setOneLine] = useState<boolean | null>(null)
  const [shownLabel, setShownLabel] = useState<string | null>(null)
  if (!thinking && oneLine !== null) {
    setOneLine(null)
  }
  if (!(thinking && oneLine) && shownLabel !== null) {
    setShownLabel(null)
  }
  useLayoutEffect(() => {
    const element = labelRef.current
    if (!thinking || oneLine !== null || !element) {
      return
    }
    const lineHeight = Number.parseFloat(getComputedStyle(element).lineHeight)
    setOneLine(!(element.getBoundingClientRect().height > lineHeight * 1.5))
  }, [thinking, oneLine])
  useLayoutEffect(() => {
    const row = rowRef.current
    const element = labelRef.current
    if (!thinking || !oneLine || !row || !element) {
      return
    }
    // The row fills the header, so its width moves with the pane but never with the cut it causes.
    const fit = (): void => {
      let others = 0
      for (const child of row.children) {
        if (child !== element) {
          others += child.getBoundingClientRect().width
        }
      }
      setShownLabel(cutToWidth(label, row.clientWidth - others, getComputedStyle(element)))
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(row)
    return () => observer.disconnect()
  }, [thinking, oneLine, label])
  return { labelRef, rowRef, oneLine, shownLabel }
}

/** The longest prefix plus "…" that fits `width`, or null when the whole text fits. */
function cutToWidth(text: string, width: number, style: CSSStyleDeclaration): string | null {
  measureContext ??= document.createElement('canvas').getContext('2d')
  const context = measureContext
  if (!context) {
    return null
  }
  context.font = `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  context.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing
  // Canvas and layout round differently; leave a pixel so the CSS ellipsis never steps in.
  const fits = (candidate: string): boolean => context.measureText(candidate).width <= width - 1
  if (fits(text)) {
    return null
  }
  let low = 0
  let high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (fits(text.slice(0, mid).trimEnd() + ELLIPSIS)) {
      low = mid
    } else {
      high = mid - 1
    }
  }
  return text.slice(0, low).trimEnd() + ELLIPSIS
}

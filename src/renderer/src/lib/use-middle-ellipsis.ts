// One line of text that loses its middle, not its end, when it doesn't fit its element: measured, so the
// "…" sits right against both halves.
import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { useIntlLocale } from '@/i18n/use-translate'
import { middleEllipsis } from '../../../shared/text/middle-ellipsis'

let measureContext: CanvasRenderingContext2D | null | undefined

type MeasuredFont = { font: string; letterSpacing: string }

function textWidth(text: string, { font, letterSpacing }: MeasuredFont): number | null {
  measureContext ??= document.createElement('canvas').getContext('2d')
  if (!measureContext) {
    return null
  }
  measureContext.font = font
  // Why: the app's letter-spacing is not part of `font`; without it a long label overflows by a few px.
  // The context is shared and ignores "normal", so reset it explicitly rather than keep the last value.
  measureContext.letterSpacing = letterSpacing === 'normal' ? '0px' : letterSpacing
  return measureContext.measureText(text).width
}

/** `text` shortened to fit its element's width with `before` and `after` kept whole beside it; `fits` once
 *  measured and the result fits, so a line that can't (or isn't measured yet) may still wrap or truncate. */
export function useMiddleEllipsis<T extends HTMLElement>(
  text: string,
  around: { before?: string; after?: string } = {}
): { ref: RefObject<T | null>; shown: string; fits: boolean } {
  const locale = useIntlLocale()
  const ref = useRef<T>(null)
  const [box, setBox] = useState<({ width: number } & MeasuredFont) | null>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) {
      return
    }
    const measure = (width: number): void => {
      const style = getComputedStyle(element)
      setBox((previous) =>
        previous?.width === width &&
        previous.font === style.font &&
        previous.letterSpacing === style.letterSpacing
          ? previous
          : { width, font: style.font, letterSpacing: style.letterSpacing }
      )
    }
    const observer = new ResizeObserver(([entry]) => measure(entry?.contentRect.width ?? 0))
    observer.observe(element)
    // A web font that finishes loading changes glyph widths without resizing the box.
    let live = true
    void document.fonts?.ready.then(() => {
      if (live) {
        // A fresh object re-renders even when the computed style string is unchanged.
        setBox((previous) => (previous ? { ...previous } : previous))
      }
    })
    return () => {
      live = false
      observer.disconnect()
    }
  }, [])
  if (box === null || textWidth('', box) === null) {
    return { ref, shown: text, fits: false }
  }
  const { before = '', after = '' } = around
  const fitsLine = (candidate: string): boolean =>
    (textWidth(before + candidate + after, box) ?? 0) <= box.width
  const shown = middleEllipsis(text, fitsLine, locale)
  return { ref, shown, fits: fitsLine(shown) }
}

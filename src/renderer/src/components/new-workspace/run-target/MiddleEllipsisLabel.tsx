// A one-line label that loses its middle, not its end, when it doesn't fit: measured, so the "…" sits
// right against both halves.
import React, { useLayoutEffect, useRef, useState } from 'react'
import { useIntlLocale } from '@/i18n/use-translate'
import { middleEllipsis } from '#shared/text/middle-ellipsis'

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

function measuredFont(style: CSSStyleDeclaration): MeasuredFont {
  const font =
    style.font || `${style.fontStyle} ${style.fontWeight} ${style.fontSize} ${style.fontFamily}`
  return { font, letterSpacing: style.letterSpacing }
}

export function MiddleEllipsisLabel({
  text,
  tailLength
}: {
  text: string
  /** Characters kept at the end, instead of an even cut. */
  tailLength?: number
}): React.JSX.Element {
  const locale = useIntlLocale()
  const ref = useRef<HTMLSpanElement>(null)
  const [box, setBox] = useState<({ width: number } & MeasuredFont) | null>(null)
  useLayoutEffect(() => {
    const element = ref.current
    if (!element) {
      return
    }
    const measure = (width: number): void => {
      const { font, letterSpacing } = measuredFont(getComputedStyle(element))
      setBox((previous) =>
        previous?.width === width &&
        previous.font === font &&
        previous.letterSpacing === letterSpacing
          ? previous
          : { width, font, letterSpacing }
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
  const shown =
    box === null || textWidth('', box) === null
      ? text
      : middleEllipsis(
          text,
          (candidate) => (textWidth(candidate, box) ?? 0) <= box.width,
          locale,
          tailLength
        )
  // Plain end truncation stays as the fallback until it is measured.
  return (
    <span ref={ref} className="block min-w-0 flex-1 truncate whitespace-pre">
      {shown}
    </span>
  )
}

// A one-line label that loses its middle, not its end, when it doesn't fit: measured, so the "…" sits
// right against both halves.
import React, { useLayoutEffect, useRef, useState } from 'react'
import { useIntlLocale } from '@/i18n/use-translate'
import { middleEllipsis } from '#shared/text/middle-ellipsis'

// Layout snaps widths to 1/64px, so equal text can differ by about that much.
const ROUNDING_PX = 0.05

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
  const rulerRef = useRef<HTMLSpanElement>(null)
  const [fitted, setFitted] = useState<{ text: string; shown: string } | null>(null)
  useLayoutEffect(() => {
    const element = ref.current
    const ruler = rulerRef.current
    if (!element || !ruler) {
      return
    }
    const fit = (): void => {
      const available = element.getBoundingClientRect().width
      if (available === 0) {
        return
      }
      const fits = (candidate: string): boolean => {
        if (ruler.dataset.text !== candidate) {
          ruler.dataset.text = candidate
        }
        return ruler.getBoundingClientRect().width <= available + ROUNDING_PX
      }
      const shown = middleEllipsis(text, fits, locale, tailLength)
      ruler.dataset.text = text
      setFitted((previous) =>
        previous?.text === text && previous.shown === shown ? previous : { text, shown }
      )
    }
    // The ruler also resizes when zoom or a loaded font changes the text but not the box.
    const observer = new ResizeObserver(fit)
    observer.observe(element)
    observer.observe(ruler)
    return () => observer.disconnect()
  }, [text, locale, tailLength])
  // Plain end truncation stays as the fallback until it is measured.
  return (
    <span ref={ref} className="relative block min-w-0 flex-1 truncate whitespace-pre">
      {fitted?.text === text ? fitted.shown : text}
      {/* Real text, not a canvas: a canvas ignores page zoom, which changes glyph widths. */}
      <span
        ref={rulerRef}
        aria-hidden="true"
        data-text={text}
        className="invisible absolute top-0 left-0 w-max before:content-[attr(data-text)]"
      />
    </span>
  )
}

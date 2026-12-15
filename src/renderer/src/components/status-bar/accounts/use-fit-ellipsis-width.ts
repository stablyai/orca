import { useLayoutEffect, type RefObject } from 'react'

/** Shrinks a truncated single-line label to end at its ellipsis, so a trailing badge keeps its gap. */
export function useFitEllipsisWidth(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  text: string
): void {
  useLayoutEffect(() => {
    const label = ref.current
    const row = label?.parentElement
    if (!enabled || !label || !row) {
      return
    }
    const fit = (): void => {
      label.style.maxWidth = ''
      const node = label.firstChild
      if (!(node instanceof Text) || label.scrollWidth <= label.clientWidth) {
        return
      }
      const style = getComputedStyle(label)
      const context = document.createElement('canvas').getContext('2d')
      if (!context) {
        return
      }
      context.font = style.font
      context.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing
      const box = label.getBoundingClientRect()
      const width = Number.parseFloat(style.width)
      // Why: rects include the menu's open animation scale; widths are measured in layout pixels.
      const scale = box.width / width || 1
      const ellipsis = context.measureText('…').width
      const limit = width - ellipsis
      const range = document.createRange()
      let end = 0
      // Why: the ellipsis follows the last whole glyph that still fits, leaving slack after it.
      for (let index = node.length; index > 0; index--) {
        range.setStart(node, index - 1)
        range.setEnd(node, index)
        const right = (range.getBoundingClientRect().right - box.left) / scale
        if (right <= limit) {
          end = right
          break
        }
      }
      label.style.maxWidth = `${end + ellipsis + 0.1}px`
    }
    let live = true
    fit()
    // Glyph widths change once the web font arrives, without resizing the row.
    void document.fonts?.ready.then(() => live && fit())
    const observer = new ResizeObserver(fit)
    observer.observe(row)
    return () => {
      live = false
      observer.disconnect()
      label.style.maxWidth = ''
    }
  }, [ref, enabled, text])
}

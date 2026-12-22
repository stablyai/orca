import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { bumpMermaidViewEpoch } from '@/components/editor/diagrams/mermaid-view-epoch'
import { useSyntaxColorScheme } from '@/lib/syntax-highlighting/syntax-color-scheme'
import { drawTypst, readTypst, type TypstResult } from './typst-renderer'

const WIDTH_STEP = 40
const MIN_WIDTH = 240
const MAX_WIDTH = 960
const DEFAULT_TEXT_PX = 13

/** The block's text size and its room, in steps, so dragging a pane's edge draws few times. */
function useTypstFit(
  block: RefObject<HTMLElement | null>,
  active: boolean
): { widthPx: number | null; textPx: number } {
  const [widthPx, setWidth] = useState<number | null>(null)
  const [textPx, setTextPx] = useState(DEFAULT_TEXT_PX)
  useLayoutEffect(() => {
    const element = block.current
    if (!active || !element) {
      return
    }
    const measure = (): void => {
      if (element.clientWidth > 0) {
        const room = Math.floor(element.clientWidth / WIDTH_STEP) * WIDTH_STEP
        setWidth(Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, room)))
        setTextPx(Number.parseFloat(getComputedStyle(element).fontSize) || DEFAULT_TEXT_PX)
      }
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [active, block])
  return { widthPx, textPx }
}

/** The block's drawing, or why it has none; null while it is being drawn or `source` is null. */
export function useTypstDrawing(
  source: string | null,
  block: RefObject<HTMLElement | null>
): TypstResult | null {
  const dark = useSyntaxColorScheme() === 'dark'
  const { widthPx, textPx } = useTypstFit(block, source !== null)
  const [drawn, setDrawn] = useState<{ source: string; result: TypstResult } | null>(null)
  const cached =
    source === null || widthPx === null ? null : readTypst(source, { dark, widthPx, textPx })
  useEffect(() => {
    if (source === null || widthPx === null) {
      return
    }
    let current = true
    const { drawn, leave } = drawTypst(source, { dark, widthPx, textPx })
    void drawn.then((result) => {
      if (current) {
        setDrawn({ source, result })
      }
    })
    return () => {
      current = false
      leave()
    }
  }, [dark, source, textPx, widthPx])
  // Until a new width, text size or scheme is drawn, the block's last drawing stands.
  const result = cached ?? (drawn !== null && drawn.source === source ? drawn.result : null)
  const drawing = result !== null && 'drawing' in result ? result.drawing : null
  const size = drawing && `${drawing.width}x${drawing.height}`
  useLayoutEffect(() => {
    bumpMermaidViewEpoch()
    return bumpMermaidViewEpoch
  }, [size])
  return result
}

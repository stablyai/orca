import { useEffect, useLayoutEffect, useState, type RefObject } from 'react'
import { bumpMermaidViewEpoch } from '@/components/editor/diagrams/mermaid-view-epoch'
import { observeChatAppearance } from '../../../media/visuals/use-native-chat-visual-theme'
import { readTypstChatColors, type TypstChatColors } from './typst-chat-colors'
import { drawTypst, readTypst, type TypstResult } from './typst-renderer'

const WIDTH_STEP = 40
const MAX_WIDTH = 960
const DEFAULT_TEXT_PX = 13
// The drawing's own `px-3`: a page wider than the rest would be shrunk, and its text with it.
const PREVIEW_PADDING_PX = 24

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
        const room = element.clientWidth - PREVIEW_PADDING_PX
        const stepped = Math.floor(room / WIDTH_STEP) * WIDTH_STEP
        setWidth(Math.min(MAX_WIDTH, Math.max(WIDTH_STEP, stepped)))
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

/** The colors of the chat around the block, which may be a terminal's own. */
function useTypstChatColors(
  block: RefObject<HTMLElement | null>,
  active: boolean
): TypstChatColors | null {
  const [colors, setColors] = useState<TypstChatColors | null>(null)
  useLayoutEffect(() => {
    const element = block.current
    if (!active || !element) {
      return
    }
    const read = (): void => {
      const next = readTypstChatColors(element)
      setColors((last) => (JSON.stringify(last) === JSON.stringify(next) ? last : next))
    }
    read()
    return observeChatAppearance(element, read)
  }, [active, block])
  return colors
}

/** The block's drawing, or why it has none; null while it is being drawn or `source` is null. */
export function useTypstDrawing(
  source: string | null,
  block: RefObject<HTMLElement | null>
): TypstResult | null {
  const colors = useTypstChatColors(block, source !== null)
  const { widthPx, textPx } = useTypstFit(block, source !== null)
  const [drawn, setDrawn] = useState<{ source: string; result: TypstResult } | null>(null)
  const cached =
    source === null || widthPx === null || colors === null
      ? null
      : readTypst(source, { colors, widthPx, textPx })
  useEffect(() => {
    if (source === null || widthPx === null || colors === null) {
      return
    }
    let current = true
    const { drawn, leave } = drawTypst(source, { colors, widthPx, textPx })
    void drawn.then((result) => {
      if (current) {
        setDrawn({ source, result })
      }
    })
    return () => {
      current = false
      leave()
    }
  }, [colors, source, textPx, widthPx])
  // Until a new width, text size or color is drawn, the block's last drawing stands.
  const result = cached ?? (drawn !== null && drawn.source === source ? drawn.result : null)
  const drawing = result !== null && 'drawing' in result ? result.drawing : null
  const size = drawing && `${drawing.width}x${drawing.height}`
  useLayoutEffect(() => {
    bumpMermaidViewEpoch()
    return bumpMermaidViewEpoch
  }, [size])
  return result
}

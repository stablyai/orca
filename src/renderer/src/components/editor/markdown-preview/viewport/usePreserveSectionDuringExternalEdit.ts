import { createRef, useEffect, useEffectEvent, useRef, useState } from 'react'
import {
  readMarkdownDomPosition,
  type MarkdownDomReadingPosition
} from './markdown-preview-dom-reading-position'

// Defer external preview text updates during selection so React cannot detach the browser’s active anchor/focus nodes mid-drag.
export function usePreserveSectionDuringExternalEdit(
  content: string,
  bodyRef: React.RefObject<HTMLDivElement | null>,
  rootRef: React.RefObject<HTMLDivElement | null>
) {
  const [preview, setPreview] = useState(() => ({
    renderedContent: content,
    readingPositionRef: createRef<MarkdownDomReadingPosition>()
  }))
  const { renderedContent } = preview
  const deferredUntilRef = useRef<number | null>(null)
  // A selection can span multiple saves. Capture the visible block just before the latest one renders.
  const applyLatestEdit = useEffectEvent(() => {
    const readingPositionRef = createRef<MarkdownDomReadingPosition>()
    readingPositionRef.current = readMarkdownDomPosition(
      rootRef.current,
      bodyRef.current,
      renderedContent,
      content
    )
    setPreview({ renderedContent: content, readingPositionRef })
  })
  useEffect(() => {
    if (content === renderedContent) {
      deferredUntilRef.current = null
      return
    }
    const body = bodyRef.current
    const hasSelectionInsideBody = (): boolean => {
      if (!body) {
        return false
      }
      const selection = window.getSelection()
      if (!selection || selection.isCollapsed) {
        return false
      }
      const anchor = selection.anchorNode
      const focus = selection.focusNode
      return (
        (anchor instanceof Node && body.contains(anchor)) ||
        (focus instanceof Node && body.contains(focus))
      )
    }
    if (!hasSelectionInsideBody()) {
      deferredUntilRef.current = null
      applyLatestEdit()
      return
    }
    // Bound deferral so an abandoned selection cannot freeze a preview while disk keeps changing.
    const MAX_DEFER_MS = 3000
    const deadline = deferredUntilRef.current ?? performance.now() + MAX_DEFER_MS
    deferredUntilRef.current = deadline
    let frameId = 0
    const waitForSelectionRelease = (): void => {
      if (performance.now() >= deadline || !hasSelectionInsideBody()) {
        deferredUntilRef.current = null
        applyLatestEdit()
        return
      }
      frameId = window.requestAnimationFrame(waitForSelectionRelease)
    }
    frameId = window.requestAnimationFrame(waitForSelectionRelease)
    return () => window.cancelAnimationFrame(frameId)
  }, [bodyRef, content, renderedContent])
  return preview
}

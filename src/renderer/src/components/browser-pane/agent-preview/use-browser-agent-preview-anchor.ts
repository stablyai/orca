// Where the deck sits, as offsets from the window's bottom-right so resizing keeps it in its corner.
import { useCallback, useEffect, useRef, useState } from 'react'
import { acquireWebviewsDragPassthrough } from '@/lib/browser/guest/webview-drag-passthrough'

const ANCHOR_STORAGE_KEY = 'orca.browserAgentPreview.anchor.v1'
const DEFAULT_ANCHOR: PreviewAnchor = { right: 16, bottom: 40 }
const EDGE_MARGIN = 8
const DRAG_THRESHOLD_PX = 3

export type PreviewAnchor = { right: number; bottom: number }

function clampAnchor(anchor: PreviewAnchor, width: number, height: number): PreviewAnchor {
  const maxRight = Math.max(EDGE_MARGIN, window.innerWidth - width - EDGE_MARGIN)
  const maxBottom = Math.max(EDGE_MARGIN, window.innerHeight - height - EDGE_MARGIN)
  return {
    right: Math.min(Math.max(anchor.right, EDGE_MARGIN), maxRight),
    bottom: Math.min(Math.max(anchor.bottom, EDGE_MARGIN), maxBottom)
  }
}

function readStoredAnchor(): PreviewAnchor {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(ANCHOR_STORAGE_KEY) ?? 'null')
    if (typeof parsed === 'object' && parsed !== null && 'right' in parsed && 'bottom' in parsed) {
      const { right, bottom } = parsed
      if (
        typeof right === 'number' &&
        Number.isFinite(right) &&
        typeof bottom === 'number' &&
        Number.isFinite(bottom)
      ) {
        return { right, bottom }
      }
    }
  } catch {
    // A corrupt entry falls back to the default corner.
  }
  return DEFAULT_ANCHOR
}

export type PreviewAnchorDrag = {
  anchor: PreviewAnchor
  dragging: boolean
  /** Starts a drag; `onTap` runs instead when the pointer barely moved. */
  beginDrag: (event: React.PointerEvent<HTMLElement>, onTap?: () => void) => void
}

/** `width`/`height` are the deck's outer footprint, so a dropped deck always stays on screen. */
export function useBrowserAgentPreviewAnchor(width: number, height: number): PreviewAnchorDrag {
  const [anchor, setAnchor] = useState<PreviewAnchor>(readStoredAnchor)
  const [dragging, setDragging] = useState(false)
  const anchorRef = useRef(anchor)
  const footprint = useRef({ width, height })
  const activeDragCleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => {
    anchorRef.current = anchor
  }, [anchor])

  useEffect(() => {
    footprint.current = { width, height }
    setAnchor((current) => {
      const clamped = clampAnchor(current, width, height)
      return clamped.right === current.right && clamped.bottom === current.bottom
        ? current
        : clamped
    })
  }, [width, height])

  useEffect(() => {
    const onResize = (): void =>
      setAnchor((current) => {
        const clamped = clampAnchor(current, footprint.current.width, footprint.current.height)
        return clamped.right === current.right && clamped.bottom === current.bottom
          ? current
          : clamped
      })
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [])

  // Unmounting mid-drag must still detach window listeners and release webview passthrough.
  useEffect(() => () => activeDragCleanupRef.current?.(), [])

  const beginDrag = useCallback((event: React.PointerEvent<HTMLElement>, onTap?: () => void) => {
    if (event.button !== 0) {
      return
    }
    activeDragCleanupRef.current?.()
    const startX = event.clientX
    const startY = event.clientY
    const origin = anchorRef.current
    let moved = false
    let ended = false
    let releasePassthrough: (() => void) | null = null
    let latest = origin

    const cleanup = (): void => {
      if (ended) {
        return
      }
      ended = true
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onEnd)
      window.removeEventListener('pointercancel', onEnd)
      window.removeEventListener('blur', onEnd)
      if (activeDragCleanupRef.current === cleanup) {
        activeDragCleanupRef.current = null
      }
      releasePassthrough?.()
      releasePassthrough = null
    }

    const onMove = (move: PointerEvent): void => {
      const dx = move.clientX - startX
      const dy = move.clientY - startY
      if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) {
        return
      }
      if (!moved) {
        moved = true
        // Guests under the deck would swallow the pointer mid-drag.
        releasePassthrough = acquireWebviewsDragPassthrough()
        setDragging(true)
      }
      latest = clampAnchor(
        { right: origin.right - dx, bottom: origin.bottom - dy },
        footprint.current.width,
        footprint.current.height
      )
      anchorRef.current = latest
      setAnchor(latest)
    }

    const onEnd = (): void => {
      cleanup()
      if (moved) {
        setDragging(false)
        try {
          window.localStorage.setItem(ANCHOR_STORAGE_KEY, JSON.stringify(latest))
        } catch {
          // Storage full or blocked: the position still holds for this session.
        }
      } else {
        onTap?.()
      }
    }

    activeDragCleanupRef.current = cleanup
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onEnd)
    window.addEventListener('pointercancel', onEnd)
    window.addEventListener('blur', onEnd)
  }, [])

  return { anchor, dragging, beginDrag }
}

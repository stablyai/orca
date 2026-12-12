import { useCallback, useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'

const DEFAULT_CHECK_DETAILS_HEIGHT = 260
const MIN_CHECK_DETAILS_HEIGHT = 72
const MAX_CHECK_DETAILS_HEIGHT = 520

export function clampCheckDetailsHeight(height: number): number {
  return Math.min(MAX_CHECK_DETAILS_HEIGHT, Math.max(MIN_CHECK_DETAILS_HEIGHT, height))
}

export function useCheckDetailsResize(enabled: boolean): {
  detailsHeight: number
  handleResizeStart: (event: ReactMouseEvent<HTMLDivElement>) => void
} {
  const [detailsHeight, setDetailsHeight] = useState(DEFAULT_CHECK_DETAILS_HEIGHT)
  const [isDragging, setIsDragging] = useState(false)
  const dragStartRef = useRef<{ y: number; height: number } | null>(null)

  const handleResizeStart = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!enabled) {
        return
      }
      event.preventDefault()
      dragStartRef.current = { y: event.clientY, height: detailsHeight }
      setIsDragging(true)
    },
    [detailsHeight, enabled]
  )

  useEffect(() => {
    if (!isDragging) {
      return
    }
    let frameId: number | null = null
    let pendingHeight: number | null = null

    const handleMouseMove = (event: MouseEvent): void => {
      const dragStart = dragStartRef.current
      if (!dragStart) {
        return
      }
      pendingHeight = clampCheckDetailsHeight(dragStart.height + event.clientY - dragStart.y)
      if (frameId !== null) {
        return
      }
      frameId = window.requestAnimationFrame(() => {
        frameId = null
        if (pendingHeight !== null) {
          setDetailsHeight(pendingHeight)
        }
      })
    }

    const handleMouseUp = (): void => {
      dragStartRef.current = null
      if (frameId !== null) {
        cancelAnimationFrame(frameId)
        frameId = null
      }
      if (pendingHeight !== null) {
        setDetailsHeight(pendingHeight)
        pendingHeight = null
      }
      setIsDragging(false)
    }

    document.addEventListener('mousemove', handleMouseMove)
    document.addEventListener('mouseup', handleMouseUp)
    return () => {
      document.removeEventListener('mousemove', handleMouseMove)
      document.removeEventListener('mouseup', handleMouseUp)
      if (frameId !== null) {
        cancelAnimationFrame(frameId)
      }
    }
  }, [isDragging])

  return { detailsHeight, handleResizeStart }
}

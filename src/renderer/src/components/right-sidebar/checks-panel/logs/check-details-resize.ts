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
  const dragRef = useRef<AbortController | null>(null)

  useEffect(() => () => dragRef.current?.abort(), [])

  const handleResizeStart = useCallback(
    (event: ReactMouseEvent<HTMLDivElement>) => {
      if (!enabled) {
        return
      }
      event.preventDefault()
      dragRef.current?.abort()
      const drag = new AbortController()
      dragRef.current = drag
      const { signal } = drag
      const startY = event.clientY
      const stop = (): void => {
        drag.abort()
        dragRef.current = null
      }
      document.addEventListener(
        'mousemove',
        (move) => {
          setDetailsHeight(clampCheckDetailsHeight(detailsHeight + move.clientY - startY))
        },
        { signal }
      )
      document.addEventListener('mouseup', stop, { signal })
      window.addEventListener('blur', stop, { signal })
    },
    [detailsHeight, enabled]
  )

  return { detailsHeight, handleResizeStart }
}

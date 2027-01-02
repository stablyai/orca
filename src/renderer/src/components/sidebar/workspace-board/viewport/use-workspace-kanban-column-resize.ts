import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type React from 'react'
import {
  WORKSPACE_BOARD_COLUMN_WIDTH_STEP,
  clampWorkspaceBoardColumnWidth
} from '#shared/workspace/status/workspace-statuses'

type UseWorkspaceKanbanColumnResizeResult = {
  columnWidth: number
  isResizingColumn: boolean
  onColumnResizeStart: (event: React.PointerEvent<HTMLElement>) => void
  onColumnResizeKeyDown: (event: React.KeyboardEvent<HTMLElement>) => void
}

export function useWorkspaceKanbanColumnResize(
  committedWidth: number,
  onCommitWidth: (width: number) => void
): UseWorkspaceKanbanColumnResizeResult {
  const [columnWidth, setColumnWidth] = useState(() =>
    clampWorkspaceBoardColumnWidth(committedWidth)
  )
  const [isResizingColumn, setIsResizingColumn] = useState(false)
  const nextCommittedWidth = clampWorkspaceBoardColumnWidth(committedWidth)
  const [renderedCommittedWidth, setRenderedCommittedWidth] = useState(nextCommittedWidth)
  const committedWidthRef = useRef(nextCommittedWidth)
  const commitWidthRef = useRef(onCommitWidth)
  const dragRef = useRef<AbortController | null>(null)
  const startXRef = useRef(0)
  const startWidthRef = useRef(columnWidth)
  const draftWidthRef = useRef(columnWidth)
  const frameRef = useRef<number | null>(null)

  commitWidthRef.current = onCommitWidth
  if (renderedCommittedWidth !== nextCommittedWidth) {
    setRenderedCommittedWidth(nextCommittedWidth)
    if (!dragRef.current && columnWidth !== nextCommittedWidth) {
      // Apply external widths before rendering children; retain the local draft during active resize.
      setColumnWidth(nextCommittedWidth)
    }
  }
  // Sync handler refs after commit so a discarded render cannot leave them on an abandoned width.
  useLayoutEffect(() => {
    committedWidthRef.current = nextCommittedWidth
    if (!dragRef.current) {
      draftWidthRef.current = nextCommittedWidth
    }
  }, [nextCommittedWidth])

  const publishDraftWidth = useCallback((width: number) => {
    const nextWidth = clampWorkspaceBoardColumnWidth(width)
    if (nextWidth === draftWidthRef.current) {
      return
    }
    draftWidthRef.current = nextWidth
    if (frameRef.current !== null) {
      return
    }
    frameRef.current = window.requestAnimationFrame(() => {
      frameRef.current = null
      setColumnWidth(draftWidthRef.current)
    })
  }, [])

  const commitDraftWidth = useCallback(() => {
    const nextWidth = clampWorkspaceBoardColumnWidth(draftWidthRef.current)
    setColumnWidth(nextWidth)
    if (nextWidth !== committedWidthRef.current) {
      committedWidthRef.current = nextWidth
      commitWidthRef.current(nextWidth)
    }
  }, [])

  const stopResize = useCallback(() => {
    if (!endResizeDrag(dragRef, frameRef)) {
      return
    }
    setIsResizingColumn(false)
    commitDraftWidth()
  }, [commitDraftWidth])

  const handlePointerMove = useCallback(
    (event: PointerEvent) => {
      if (!dragRef.current) {
        return
      }
      if ((event.buttons & 1) === 0) {
        stopResize()
        return
      }
      publishDraftWidth(startWidthRef.current + event.clientX - startXRef.current)
    },
    [publishDraftWidth, stopResize]
  )

  useEffect(() => {
    return () => {
      endResizeDrag(dragRef, frameRef)
    }
  }, [])

  const onColumnResizeStart = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      dragRef.current?.abort()
      const drag = new AbortController()
      dragRef.current = drag
      const { signal } = drag
      window.addEventListener('pointermove', handlePointerMove, { signal })
      window.addEventListener('pointerup', stopResize, { signal })
      window.addEventListener('pointercancel', stopResize, { signal })
      window.addEventListener('blur', stopResize, { signal })
      setIsResizingColumn(true)
      startXRef.current = event.clientX
      startWidthRef.current = draftWidthRef.current
      document.body.style.cursor = 'col-resize'
      document.body.style.userSelect = 'none'
    },
    [handlePointerMove, stopResize]
  )

  const onColumnResizeKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const direction = event.key === 'ArrowRight' ? 1 : -1
      const step = WORKSPACE_BOARD_COLUMN_WIDTH_STEP * (event.shiftKey ? 2 : 1)
      publishDraftWidth(draftWidthRef.current + direction * step)
      cancelDraftFrame(frameRef)
      commitDraftWidth()
    },
    [commitDraftWidth, publishDraftWidth]
  )

  return {
    columnWidth,
    isResizingColumn,
    onColumnResizeStart,
    onColumnResizeKeyDown
  }
}

/** Stops following the pointer and shows the normal cursor again; false when no resize was running. */
function endResizeDrag(
  dragRef: React.RefObject<AbortController | null>,
  frameRef: React.RefObject<number | null>
): boolean {
  if (!dragRef.current) {
    return false
  }
  dragRef.current.abort()
  dragRef.current = null
  cancelDraftFrame(frameRef)
  document.body.style.cursor = ''
  document.body.style.userSelect = ''
  return true
}

function cancelDraftFrame(frameRef: React.RefObject<number | null>): void {
  if (frameRef.current !== null) {
    cancelAnimationFrame(frameRef.current)
    frameRef.current = null
  }
}

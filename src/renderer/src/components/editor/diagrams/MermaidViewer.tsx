import React, { useCallback, useLayoutEffect, useRef } from 'react'
import {
  scrollTopCache,
  setWithLRU
} from '@/components/editor/model-lifetime/retention/editor-view-state-cache'
import MermaidBlock from './MermaidBlock'
import { useMermaidDiagramExpand } from './use-mermaid-diagram-expand'

type MermaidViewerProps = {
  content: string
  scrollCacheKey: string
}

// Render full .mmd/.mermaid files directly as diagram source.
export default function MermaidViewer({
  content,
  scrollCacheKey
}: MermaidViewerProps): React.JSX.Element {
  const rootRef = useRef<HTMLDivElement>(null)
  const pendingScrollTopRef = useRef<number | undefined>(undefined)
  // The source last drawn: a loaded renderer draws before this viewer's own layout effects run.
  const drawnSourceRef = useRef<string | null>(null)
  const restoreObserverRef = useRef<ResizeObserver | null>(null)
  const expandDiagram = useMermaidDiagramExpand()
  const diagramSource = content.trim()

  const cancelPendingScroll = useCallback(() => {
    pendingScrollTopRef.current = undefined
    restoreObserverRef.current?.disconnect()
    restoreObserverRef.current = null
  }, [])
  const restorePendingScroll = useCallback(() => {
    const container = rootRef.current
    const targetScrollTop = pendingScrollTopRef.current
    if (!container || targetScrollTop === undefined || container.clientHeight === 0) {
      return
    }
    const maxScrollTop = Math.max(0, container.scrollHeight - container.clientHeight)
    if (drawnSourceRef.current !== diagramSource && maxScrollTop < targetScrollTop) {
      return
    }
    container.scrollTop = Math.min(targetScrollTop, maxScrollTop)
    cancelPendingScroll()
  }, [cancelPendingScroll, diagramSource])
  const onRenderComplete = useCallback(() => {
    drawnSourceRef.current = diagramSource
    restorePendingScroll()
  }, [diagramSource, restorePendingScroll])

  useLayoutEffect(() => {
    const container = rootRef.current
    if (!container) {
      return
    }

    let throttleTimer: ReturnType<typeof setTimeout> | null = null

    const onScroll = (): void => {
      if (throttleTimer !== null) {
        clearTimeout(throttleTimer)
      }
      throttleTimer = setTimeout(() => {
        setWithLRU(scrollTopCache, scrollCacheKey, container.scrollTop)
        throttleTimer = null
      }, 150)
    }

    container.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      // Before async SVG renders, zero layout must not overwrite cached scroll during quick switches or Strict Mode remounts.
      if (container.scrollHeight > container.clientHeight || container.scrollTop > 0) {
        setWithLRU(scrollTopCache, scrollCacheKey, container.scrollTop)
      }
      if (throttleTimer !== null) {
        clearTimeout(throttleTimer)
      }
      container.removeEventListener('scroll', onScroll)
    }
  }, [scrollCacheKey])

  useLayoutEffect(() => {
    const container = rootRef.current
    const targetScrollTop = scrollTopCache.get(scrollCacheKey)
    pendingScrollTopRef.current = targetScrollTop
    if (!container || targetScrollTop === undefined) {
      return
    }
    const observer =
      typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(restorePendingScroll)
    restoreObserverRef.current = observer
    observer?.observe(container)
    // User scrolling wins over a restore that is still waiting on render or layout.
    const userScrollEvents = ['wheel', 'pointerdown', 'touchstart', 'keydown'] as const
    userScrollEvents.forEach((type) =>
      container.addEventListener(type, cancelPendingScroll, { passive: true })
    )
    restorePendingScroll()
    return () => {
      observer?.disconnect()
      cancelPendingScroll()
      userScrollEvents.forEach((type) => container.removeEventListener(type, cancelPendingScroll))
    }
  }, [scrollCacheKey, diagramSource, restorePendingScroll, cancelPendingScroll])

  return (
    <div ref={rootRef} className="mermaid-viewer h-full min-h-0 overflow-auto scrollbar-editor">
      <div className="mermaid-viewer-canvas">
        <MermaidBlock
          content={diagramSource}
          onRenderComplete={onRenderComplete}
          onExpand={expandDiagram}
        />
      </div>
    </div>
  )
}

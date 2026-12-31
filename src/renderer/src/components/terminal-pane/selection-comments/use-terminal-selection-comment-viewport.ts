import { useCallback, useEffect, useRef, useState } from 'react'
import type { IMarker } from '@xterm/xterm'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { RectBox } from './terminal-selection-comment-geometry'
import type { TerminalSelectionComment } from './terminal-selection-comment-model'

export type TerminalSelectionViewportSnapshot = {
  viewportY: number
  cols: number
  rows: number
  screenRect: RectBox
  containerSize: { width: number; height: number }
  topInset: number
  resolvedStartLines: ReadonlyMap<string, number>
}

function readViewportSnapshot(
  pane: ManagedPane,
  markers: ReadonlyMap<string, IMarker>
): TerminalSelectionViewportSnapshot | null {
  const screenEl = pane.terminal.element?.querySelector('.xterm-screen')
  if (!(screenEl instanceof HTMLElement)) {
    return null
  }
  const containerRect = pane.container.getBoundingClientRect()
  const screenDomRect = screenEl.getBoundingClientRect()
  if (
    containerRect.width <= 0 ||
    containerRect.height <= 0 ||
    screenDomRect.width <= 0 ||
    screenDomRect.height <= 0
  ) {
    return null
  }
  const topInsetRaw = window
    .getComputedStyle(pane.container)
    .getPropertyValue('--orca-pane-top-banner-offset')
  const parsedTopInset = Number.parseFloat(topInsetRaw)
  const resolvedStartLines = new Map<string, number>()
  for (const [commentId, marker] of markers) {
    if (!marker.isDisposed && marker.line >= 0) {
      resolvedStartLines.set(commentId, marker.line)
    }
  }
  return {
    viewportY: pane.terminal.buffer.active.viewportY,
    cols: pane.terminal.cols,
    rows: pane.terminal.rows,
    screenRect: {
      left: screenDomRect.left - containerRect.left,
      top: screenDomRect.top - containerRect.top,
      width: screenDomRect.width,
      height: screenDomRect.height
    },
    containerSize: {
      width: containerRect.width,
      height: containerRect.height
    },
    topInset: Number.isFinite(parsedTopInset) ? parsedTopInset : 0,
    resolvedStartLines
  }
}

export function useTerminalSelectionCommentViewport({
  pane,
  eligible,
  comments,
  hasDraft
}: {
  pane: ManagedPane
  eligible: boolean
  comments: readonly TerminalSelectionComment[]
  hasDraft: boolean
}): {
  viewportSnapshot: TerminalSelectionViewportSnapshot | null
  refreshViewport: () => void
} {
  const [viewportSnapshot, setViewportSnapshot] =
    useState<TerminalSelectionViewportSnapshot | null>(null)
  const markersByCommentIdRef = useRef<Map<string, IMarker>>(new Map())

  const refreshViewport = useCallback(() => {
    const next = readViewportSnapshot(pane, markersByCommentIdRef.current)
    if (next) {
      setViewportSnapshot(next)
    }
  }, [pane])

  // Sync live xterm markers so line indicators survive scrollback trimming.
  useEffect(() => {
    const markers = markersByCommentIdRef.current
    const activeIds = new Set(comments.map((item) => item.id))
    for (const [commentId, marker] of markers) {
      if (!activeIds.has(commentId)) {
        marker.dispose()
        markers.delete(commentId)
      }
    }
    const buffer = pane.terminal.buffer.active
    if (buffer.type === 'normal') {
      const cursorLine = buffer.baseY + buffer.cursorY
      for (const item of comments) {
        if (!markers.has(item.id)) {
          const marker = pane.terminal.registerMarker(item.startLine - cursorLine)
          if (marker) {
            markers.set(item.id, marker)
          }
        }
      }
    }
    if (comments.length > 0 || hasDraft) {
      refreshViewport()
    }
  }, [comments, hasDraft, pane.terminal, refreshViewport])

  useEffect(() => {
    const markers = markersByCommentIdRef.current
    return () => {
      for (const marker of markers.values()) {
        marker.dispose()
      }
      markers.clear()
    }
  }, [])

  const hasOverlayContent = comments.length > 0 || hasDraft
  useEffect(() => {
    if (!eligible || !hasOverlayContent) {
      return
    }
    let rafId: number | null = null
    const scheduleRefresh = (): void => {
      if (rafId !== null) {
        return
      }
      rafId = window.requestAnimationFrame(() => {
        rafId = null
        refreshViewport()
      })
    }
    const scrollDisposable = pane.terminal.onScroll(scheduleRefresh)
    const resizeDisposable = pane.terminal.onResize(scheduleRefresh)
    const lineFeedDisposable = pane.terminal.onLineFeed(scheduleRefresh)
    const resizeObserver =
      typeof ResizeObserver !== 'undefined' ? new ResizeObserver(scheduleRefresh) : null
    resizeObserver?.observe(pane.container)
    scheduleRefresh()
    return () => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId)
      }
      scrollDisposable.dispose()
      resizeDisposable.dispose()
      lineFeedDisposable.dispose()
      resizeObserver?.disconnect()
    }
  }, [eligible, hasOverlayContent, pane.container, pane.terminal, refreshViewport])

  return { viewportSnapshot, refreshViewport }
}

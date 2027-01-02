import { useCallback, useEffect, useState } from 'react'
import type { ManagedPane } from '@/lib/pane-manager/pane-manager-types'
import type { CommentAnchorResolution, RectBox } from './terminal-selection-comment-geometry'
import type { TerminalSelectionComment } from './terminal-selection-comment-model'
import { terminalSelectionCommentRuntime } from './terminal-selection-comment-runtime'

export type TerminalSelectionViewportSnapshot = {
  viewportY: number
  cols: number
  rows: number
  screenRect: RectBox
  containerSize: { width: number; height: number }
  topInset: number
  draftAnchor: CommentAnchorResolution | undefined
  commentAnchors: ReadonlyMap<string, CommentAnchorResolution>
}

function readViewportSnapshot(
  pane: ManagedPane,
  paneKey: string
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
    draftAnchor: terminalSelectionCommentRuntime.readDraftAnchor(paneKey),
    commentAnchors: terminalSelectionCommentRuntime.readCommentAnchors(paneKey)
  }
}

export function useTerminalSelectionCommentViewport({
  pane,
  paneKey,
  eligible,
  comments,
  hasDraft
}: {
  pane: ManagedPane
  paneKey: string
  eligible: boolean
  comments: readonly TerminalSelectionComment[]
  hasDraft: boolean
}): {
  viewportSnapshot: TerminalSelectionViewportSnapshot | null
  refreshViewport: () => void
} {
  const [viewportSnapshot, setViewportSnapshot] =
    useState<TerminalSelectionViewportSnapshot | null>(null)

  const refreshViewport = useCallback(() => {
    const next = readViewportSnapshot(pane, paneKey)
    if (next) {
      setViewportSnapshot(next)
    }
  }, [pane, paneKey])

  // Ensure any comment created without a draft marker gets a pane-owned anchor; never dispose on visibility unmount.
  useEffect(() => {
    for (const item of comments) {
      terminalSelectionCommentRuntime.ensureCommentAnchor(
        paneKey,
        pane.terminal,
        item.id,
        item.startLine
      )
    }
    if (comments.length > 0 || hasDraft) {
      refreshViewport()
    }
  }, [comments, hasDraft, pane.terminal, paneKey, refreshViewport])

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

import { useCallback, useLayoutEffect } from 'react'
import { isPaneMotionActive } from '@/lib/pane-manager/pane-layout/pane-motion'
import { watchDevicePixelRatio } from '@/lib/dom/device-pixel-ratio-watch'
import {
  arePaneTitleOverlayRectsEqual,
  clearPaneTitleOverlayRects,
  computePaneTitleOverlayRect,
  type PaneBorderInsets,
  type PaneTitleOverlayRect
} from './pane-title-overlay-rects'
import type { TerminalPaneGroups } from '../controller/terminal-pane-groups'

function readPaneBorderInsets(paneContainer: HTMLElement): PaneBorderInsets {
  // clientTop/clientLeft round to integers and overshoot Chromium's DPR-snapped 1px border.
  const style = paneContainer.ownerDocument.defaultView?.getComputedStyle(paneContainer)
  const left = style ? Number.parseFloat(style.borderLeftWidth) : Number.NaN
  const right = style ? Number.parseFloat(style.borderRightWidth) : Number.NaN
  const top = style ? Number.parseFloat(style.borderTopWidth) : Number.NaN
  return {
    left: Number.isFinite(left) ? left : paneContainer.clientLeft,
    right: Number.isFinite(right) ? right : paneContainer.clientLeft,
    top: Number.isFinite(top) ? top : paneContainer.clientTop
  }
}

/** Where the overlay layer (the root's absolute sibling) starts: the root's box minus its flush-edge
 *  margins, which pull the root 1px past the layer on the left (terminal.css [data-flush-edges]). */
function readOverlayLayerOrigin(root: HTMLElement): { left: number; top: number } {
  const rect = root.getBoundingClientRect()
  const style = root.ownerDocument.defaultView?.getComputedStyle(root)
  const marginLeft = style ? Number.parseFloat(style.marginLeft) : Number.NaN
  const marginTop = style ? Number.parseFloat(style.marginTop) : Number.NaN
  return {
    left: rect.left - (Number.isFinite(marginLeft) ? marginLeft : 0),
    top: rect.top - (Number.isFinite(marginTop) ? marginTop : 0)
  }
}

export function usePaneTitleOverlayGeometry({
  tabSurface,
  paneHost,
  expansion,
  titles,
  rename,
  launch,
  restoredBanner,
  mount
}: Pick<
  TerminalPaneGroups,
  | 'tabSurface'
  | 'paneHost'
  | 'expansion'
  | 'titles'
  | 'rename'
  | 'launch'
  | 'restoredBanner'
  | 'mount'
>): void {
  const { isolatedPaneKey, isVisible } = tabSurface
  const { containerRef, managerRef, paneCount, paneLayoutRevision } = paneHost
  const { expandedPaneId } = expansion
  const { paneTitles, setPaneTitleOverlayRects } = titles
  const { renamingPaneId } = rename
  const { shouldMeasureHiddenStartup } = launch
  const { sessionRestoredBannerPaneIds } = restoredBanner
  const { terminalManager } = mount
  const syncPaneTitleOverlayRects = useCallback((): void => {
    const manager = managerRef.current
    const container = containerRef.current
    if (!terminalManager || manager !== terminalManager || !container) {
      setPaneTitleOverlayRects(clearPaneTitleOverlayRects)
      return
    }
    const containerRect = readOverlayLayerOrigin(container)
    const nextRects: Record<number, PaneTitleOverlayRect> = {}
    for (const pane of manager.getPanes()) {
      const paneRect = pane.container.getBoundingClientRect()
      if (paneRect.width <= 0 || paneRect.height <= 0) {
        continue
      }
      nextRects[pane.id] = computePaneTitleOverlayRect(
        paneRect,
        containerRect,
        readPaneBorderInsets(pane.container)
      )
    }
    setPaneTitleOverlayRects((previous) =>
      arePaneTitleOverlayRectsEqual(previous, nextRects) ? previous : nextRects
    )
  }, [terminalManager, containerRef, managerRef, setPaneTitleOverlayRects])

  useLayoutEffect(() => {
    const manager = managerRef.current
    const container = containerRef.current
    if (!terminalManager || manager !== terminalManager || !container) {
      setPaneTitleOverlayRects(clearPaneTitleOverlayRects)
      return
    }
    // Hidden overlays are display:none; keeping their last rects avoids a forced layout and a pane re-render on every workspace switch.
    if (!isVisible && !shouldMeasureHiddenStartup) {
      return
    }
    let frame: number | null = null
    const scheduleSync = (): void => {
      if (frame !== null) {
        cancelAnimationFrame(frame)
      }
      frame = requestAnimationFrame(() => {
        frame = null
        syncPaneTitleOverlayRects()
      })
    }
    // The split installs its starting geometry in a microtask. Measuring now flashes the final header.
    if (isPaneMotionActive(container)) {
      scheduleSync()
    } else {
      syncPaneTitleOverlayRects()
    }
    const resizeObserver = new ResizeObserver(scheduleSync)
    resizeObserver.observe(container)
    for (const pane of manager.getPanes()) {
      resizeObserver.observe(pane.container)
    }
    const stopWatchingDpr = watchDevicePixelRatio(scheduleSync)
    return () => {
      stopWatchingDpr()
      resizeObserver.disconnect()
      if (frame !== null) {
        cancelAnimationFrame(frame)
      }
    }
  }, [
    expandedPaneId,
    isolatedPaneKey,
    isVisible,
    paneCount,
    paneLayoutRevision,
    paneTitles,
    renamingPaneId,
    sessionRestoredBannerPaneIds,
    shouldMeasureHiddenStartup,
    syncPaneTitleOverlayRects,
    containerRef,
    managerRef,
    terminalManager,
    setPaneTitleOverlayRects
  ])
}

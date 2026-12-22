import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { acquireWebviewsDragPassthrough } from '../browser-pane/host-guest/drag/webview-drag-passthrough'
import { useTranslate } from '@/i18n/use-translate'
import {
  getDraggedSplitRatio,
  getSecondPaneMinRatioCap,
  MAX_SPLIT_RATIO,
  measureSplitRatio,
  MIN_SPLIT_RATIO,
  readSplitRatio
} from './pane-split-drag-ratio'
import {
  getThinSeamGrabSegments,
  rowReachesSeam,
  sameGrabSegments,
  type GrabSegment
} from './thin-seam-grab-segments'

const TAB_ROW_SELECTOR = '[data-tab-group-strip-id]'
// Matches --divider-grab-reach in main.css, for when the variable can't be read.
const DEFAULT_GRAB_REACH_PX = 7
const WHOLE_SEAM: React.CSSProperties[] = [{}]
// Keyboard steps as a share of the split: Arrow moves 2%, Shift+Arrow 10%.
const KEY_STEP = 0.02
const KEY_BIG_STEP = 0.1

/**
 * Keeps a vertical 1px seam's grab segments off adjacent tab rows and terminal scrollbars. Reads real
 * row bounds, so nested seams and live drags of inner splits (which resize groups) stay exact.
 */
function useTabRowGrabSegments(
  handleRef: React.RefObject<HTMLDivElement | null>,
  enabled: boolean,
  layoutKey: unknown
): GrabSegment[] | null {
  const [segments, setSegments] = useState<GrabSegment[] | null>(null)
  // oxlint-disable-next-line react-doctor/effect-needs-cleanup -- cleanup disconnects the one observer that measure() re-targets.
  useLayoutEffect(() => {
    const handle = handleRef.current
    const firstPane = handle?.previousElementSibling
    const secondPane = handle?.nextElementSibling
    if (!enabled || !handle || !firstPane || !secondPane) {
      setSegments(null)
      return
    }
    const reachPx =
      Number.parseFloat(getComputedStyle(handle).getPropertyValue('--divider-grab-reach')) ||
      DEFAULT_GRAB_REACH_PX
    // Why heights: a row sits at its group's top, so only a height change moves it along the seam;
    // dragging an inner split beside it changes widths only. The pane's width is watched too: an outer
    // resize can bring a narrow column's rows into reach without changing any group's height.
    const observer = new ResizeObserver((entries) => {
      let moved = false
      for (const entry of entries) {
        const size =
          entry.target === secondPane ? entry.contentRect.width : entry.contentRect.height
        if (entry.target === handle || sizes.get(entry.target) !== size) {
          moved = true
        }
        sizes.set(entry.target, size)
      }
      if (moved) {
        measure()
      }
    })
    // Why only groups holding a row in reach: an inner split elsewhere in the pane resizes groups
    // none of this seam's rows sit in. Re-targeted on every measure, as rows come into or leave reach.
    const leftRows = firstPane.querySelectorAll(TAB_ROW_SELECTOR)
    const observedGroups = new Set<Element>()
    const sizes = new Map<Element, number>()
    const measure = (): void => {
      const seam = handle.getBoundingClientRect()
      const rows = Array.from(secondPane.querySelectorAll(TAB_ROW_SELECTOR))
      const boxes = rows.map((row) => row.getBoundingClientRect())
      const attached = new Set<Element>()
      const leftGaps: DOMRect[] = []
      for (const row of leftRows) {
        const group = row.parentElement
        const box = row.getBoundingClientRect()
        if (group && box.right >= seam.left) {
          attached.add(group)
          if (!observedGroups.has(group)) {
            surfaces.observe(group, { attributeFilter: ['data-active-terminal-surface'] })
          }
          // The retained xterm scrollbar runs down the right edge of its group's body.
          leftGaps.push(
            group.hasAttribute('data-active-terminal-surface') ? group.getBoundingClientRect() : box
          )
        }
      }
      const next = getThinSeamGrabSegments(seam, boxes, reachPx, leftGaps)
      setSegments((previous) => (previous && sameGrabSegments(previous, next) ? previous : next))
      for (const [index, row] of rows.entries()) {
        if (row.parentElement && rowReachesSeam(seam, boxes[index]!, reachPx)) {
          attached.add(row.parentElement)
        }
      }
      for (const group of observedGroups) {
        if (!attached.has(group)) {
          observer.unobserve(group)
          observedGroups.delete(group)
          sizes.delete(group)
        }
      }
      for (const group of attached) {
        if (!observedGroups.has(group)) {
          observer.observe(group)
          observedGroups.add(group)
        }
      }
    }
    // Switching tabs can expose a terminal scrollbar without resizing the group.
    const surfaces = new MutationObserver(measure)
    observer.observe(handle)
    observer.observe(secondPane)
    measure()
    return () => {
      observer.disconnect()
      surfaces.disconnect()
    }
  }, [enabled, handleRef, layoutKey])
  return segments
}

/** Space the split's two panes share: the container minus the handle. */
function getAvailableSplitPx(handle: HTMLElement, isHorizontal: boolean): number {
  const container = handle.parentElement?.getBoundingClientRect()
  const own = handle.getBoundingClientRect()
  return container
    ? isHorizontal
      ? container.width - own.width
      : container.height - own.height
    : 0
}

/**
 * The painted cap, in whole percent, that a second-pane min-width puts on the first pane's share; null
 * when unconstrained. Re-read as the container resizes, since a narrower split lowers the cap.
 */
function useSecondPaneMinPercentCap(
  handleRef: React.RefObject<HTMLDivElement | null>,
  secondPaneMinWidth: number | undefined,
  isHorizontal: boolean
): number | null {
  const [cap, setCap] = useState<number | null>(null)
  useLayoutEffect(() => {
    const handle = handleRef.current
    const container = handle?.parentElement
    if (secondPaneMinWidth === undefined || !handle || !container) {
      setCap(null)
      return
    }
    const measure = (): void => {
      const availablePx = getAvailableSplitPx(handle, isHorizontal)
      setCap(Math.round(getSecondPaneMinRatioCap(secondPaneMinWidth, availablePx) * 100))
    }
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    measure()
    return () => observer.disconnect()
  }, [handleRef, isHorizontal, secondPaneMinWidth])
  return cap
}

/** Shared hover/drag indicator (10px tinted band and 2px accent line) for split gutters and panel dividers. */
export function PanelDragHandleBand(): React.JSX.Element {
  return <span className="panel-drag-handle-band" aria-hidden="true" />
}

export function ResizeHandle({
  direction,
  ratio,
  gutter = false,
  avoidTabRows = false,
  secondPaneMinWidth,
  layoutKey,
  onResizeStart,
  onResizeEnd,
  onRatioChange
}: {
  direction: 'horizontal' | 'vertical'
  /** The first pane's share of the split, as rendered; read out to assistive tech. */
  ratio: number
  /** A tab-group seam: a 1px line whose invisible grab area reaches past it (main.css .is-gutter). */
  gutter?: boolean
  /** Vertical seams: keep the grab area off adjacent tab rows and terminal scrollbars. */
  avoidTabRows?: boolean
  /** Px the second pane keeps (its CSS min-width), so the seam tracks the pointer and commits the painted ratio. */
  secondPaneMinWidth?: number
  /** Changes when the layout beside the seam changes, so tab rows are found again. */
  layoutKey?: unknown
  onResizeStart: () => void
  onResizeEnd?: () => void
  onRatioChange: (ratio: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const isHorizontal = direction === 'horizontal'
  const [dragging, setDragging] = useState(false)
  const handleRef = useRef<HTMLDivElement>(null)
  const activeResizeCleanupRef = useRef<((updateDragging?: boolean) => void) | null>(null)

  useEffect(
    () => () => {
      activeResizeCleanupRef.current?.(false)
    },
    []
  )

  const onResizeDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement> | React.PointerEvent<HTMLDivElement>) => {
      // Remote desktops can change mouse pointer IDs mid-drag. Let Chromium send mousedown.
      const pointer = 'pointerId' in event ? event : null
      if (pointer?.pointerType === 'mouse' || event.button !== 0) {
        return
      }
      event.preventDefault()
      // Why: a second pointer must not steal or finalize the active gesture.
      if (activeResizeCleanupRef.current) {
        return
      }
      const handle = event.currentTarget
      // Preventing the press's default action leaves keyboard focus on the handle.
      if (document.activeElement === handle) {
        handle.blur()
      }
      const container = handle.parentElement
      if (!container) {
        return
      }
      const firstPane = handle.previousElementSibling as HTMLElement | null
      const secondPane = handle.nextElementSibling as HTMLElement | null
      if (!firstPane || !secondPane) {
        return
      }
      onResizeStart()
      setDragging(true)
      if (pointer) {
        handle.setPointerCapture(pointer.pointerId)
      }
      // Why: a guest page under the first move takes the gesture before capture activates; keep guests click-through.
      const releaseWebviewDragPassthrough = acquireWebviewsDragPassthrough()
      const startRect = container.getBoundingClientRect()
      const handleRect = handle.getBoundingClientRect()
      const handleSize = isHorizontal ? handleRect.width : handleRect.height
      const startPos = isHorizontal ? event.clientX : event.clientY
      // A min-width can hold the painted seam away from the stored ratio, so start from what is painted.
      const startRatio =
        (secondPaneMinWidth === undefined ? readSplitRatio(firstPane, secondPane) : null) ??
        measureSplitRatio(firstPane, secondPane, isHorizontal)
      let draggedRatio: number | null = null

      const followPointer = (pointerEvent: MouseEvent): void => {
        // Why: read the container each event so a mid-drag move or resize (sidebar, window, dock) keeps the seam under the pointer.
        const rect = container.getBoundingClientRect()
        const availablePx = (isHorizontal ? rect.width : rect.height) - handleSize
        const dragged = getDraggedSplitRatio({
          startRatio,
          startPos,
          pos: isHorizontal ? pointerEvent.clientX : pointerEvent.clientY,
          startContainerPos: isHorizontal ? startRect.left : startRect.top,
          containerPos: isHorizontal ? rect.left : rect.top,
          startAvailablePx: (isHorizontal ? startRect.width : startRect.height) - handleSize,
          availablePx
        })
        if (dragged === null) {
          return
        }
        const clamped =
          secondPaneMinWidth === undefined
            ? dragged
            : Math.min(dragged, getSecondPaneMinRatioCap(secondPaneMinWidth, availablePx))
        draggedRatio = clamped
        // The read-out follows the drag; the store commits once on release.
        handle.setAttribute('aria-valuenow', String(Math.round(clamped * 100)))
        handle.setAttribute('aria-valuetext', `${Math.round(clamped * 100)}%`)
        // Write pane styles during drag to avoid 60–120 global store updates per second; commit once on release.
        firstPane.style.flex = `${clamped} 1 0%`
        secondPane.style.flex = `${1 - clamped} 1 0%`
      }

      const ownsGesture = (next: MouseEvent): boolean => {
        if (!(next instanceof PointerEvent)) {
          return !pointer
        }
        return pointer
          ? next.pointerId === pointer.pointerId && next.pointerType === pointer.pointerType
          : next.pointerType === 'mouse' && next.button === 0
      }

      const onMove = (moveEvent: MouseEvent): void => {
        if (ownsGesture(moveEvent)) {
          // Releasing the primary button while another stays down produces a move, not pointerup.
          if ((moveEvent.buttons & 1) === 0) {
            cleanup()
          } else {
            followPointer(moveEvent)
          }
        }
      }

      const listeners = new AbortController()
      const options = { signal: listeners.signal }
      const cleanup = (updateDragging = true): void => {
        if (listeners.signal.aborted) {
          return
        }
        listeners.abort()
        activeResizeCleanupRef.current = null
        releaseWebviewDragPassthrough()
        onResizeEnd?.()
        if (draggedRatio !== null) {
          onRatioChange(draggedRatio)
        }
        if (updateDragging) {
          setDragging(false)
        }
        try {
          if (pointer && handle.hasPointerCapture(pointer.pointerId)) {
            handle.releasePointerCapture(pointer.pointerId)
          }
        } catch {
          // Best effort: unmount cleanup can run after Chromium has already dropped capture.
        }
      }

      const onUp = (upEvent: MouseEvent): void => {
        if (!ownsGesture(upEvent) || (!pointer && upEvent.button !== 0)) {
          return
        }
        // Why: the layout may have shifted since the last move; commit where the pointer actually released.
        if (draggedRatio !== null) {
          followPointer(upEvent)
        }
        cleanup()
      }

      const onCancel = (cancelEvent: PointerEvent): void => {
        if (ownsGesture(cancelEvent)) {
          cleanup()
        }
      }

      window.addEventListener(pointer ? 'pointermove' : 'mousemove', onMove, options)
      window.addEventListener(pointer ? 'pointerup' : 'mouseup', onUp, options)
      if (pointer) {
        window.addEventListener('pointercancel', onCancel, options)
        handle.addEventListener('lostpointercapture', onCancel, options)
      }
      // Recover a missed release on a fresh press, never on a compatibility mousedown.
      window.addEventListener('pointerdown', onCancel, { capture: true, signal: listeners.signal })
      window.addEventListener('blur', () => cleanup(), options)
      const onVisibilityChange = (): void => {
        if (document.visibilityState === 'hidden') {
          cleanup()
        }
      }
      document.addEventListener('visibilitychange', onVisibilityChange, options)
      activeResizeCleanupRef.current = cleanup
    },
    [isHorizontal, onRatioChange, onResizeStart, onResizeEnd, secondPaneMinWidth]
  )

  const onKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const handle = event.currentTarget
      const firstPane = handle.previousElementSibling as HTMLElement | null
      const secondPane = handle.nextElementSibling as HTMLElement | null
      // Modified arrows belong to app and OS shortcuts.
      if (
        !firstPane ||
        !secondPane ||
        activeResizeCleanupRef.current ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      ) {
        return
      }
      const stored =
        readSplitRatio(firstPane, secondPane) ??
        measureSplitRatio(firstPane, secondPane, isHorizontal)
      // A min-width can hold the painted seam below the stored ratio; step from and up to what is painted.
      const cap =
        secondPaneMinWidth === undefined
          ? 1
          : getSecondPaneMinRatioCap(secondPaneMinWidth, getAvailableSplitPx(handle, isHorizontal))
      const current = Math.min(stored, cap)
      const step = event.shiftKey ? KEY_BIG_STEP : KEY_STEP
      const [decrease, increase] = isHorizontal
        ? ['ArrowLeft', 'ArrowRight']
        : ['ArrowUp', 'ArrowDown']
      // Like a drag, a restored ratio outside the clamp can only move back inward.
      const min = Math.min(MIN_SPLIT_RATIO, current)
      const max = Math.min(cap, Math.max(MAX_SPLIT_RATIO, current))
      const target =
        event.key === decrease
          ? current - step
          : event.key === increase
            ? current + step
            : event.key === 'Home'
              ? min
              : event.key === 'End'
                ? max
                : null
      if (target === null) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const next = Math.min(max, Math.max(min, target))
      if (next !== current) {
        onRatioChange(next)
      }
    },
    [isHorizontal, onRatioChange, secondPaneMinWidth]
  )

  const tabRowSegments = useTabRowGrabSegments(
    handleRef,
    gutter && isHorizontal && avoidTabRows,
    layoutKey
  )
  const percentCap = useSecondPaneMinPercentCap(handleRef, secondPaneMinWidth, isHorizontal)
  const valueNow = Math.min(Math.round(ratio * 100), percentCap ?? 100)
  const grabSegments = gutter ? (tabRowSegments ?? WHOLE_SEAM) : null

  return (
    <div
      ref={handleRef}
      className={`tab-group-split-resize-handle ${
        isHorizontal ? 'is-vertical' : 'is-horizontal'
      }${gutter ? ' is-gutter panel-drag-handle' : ''}${dragging ? ' is-dragging' : ''}`}
      role="separator"
      tabIndex={0}
      // Side-by-side panes are split by a vertical line.
      aria-orientation={isHorizontal ? 'vertical' : 'horizontal'}
      aria-label={t('components.paneResize.resizeSplit', 'Resize split')}
      // The same bounds the keys and a drag clamp to: a restored ratio outside them stays in range.
      aria-valuemin={Math.round(Math.min(MIN_SPLIT_RATIO, ratio) * 100)}
      aria-valuemax={Math.min(
        Math.round(Math.max(MAX_SPLIT_RATIO, ratio) * 100),
        percentCap ?? 100
      )}
      aria-valuenow={valueNow}
      aria-valuetext={`${valueNow}%`}
      onPointerDown={onResizeDown}
      onMouseDown={onResizeDown}
      onKeyDown={onKeyDown}
    >
      {grabSegments?.map((style, index) => (
        <div key={index} className="tab-group-split-grab" style={style} />
      ))}
      {gutter ? <PanelDragHandleBand /> : null}
    </div>
  )
}

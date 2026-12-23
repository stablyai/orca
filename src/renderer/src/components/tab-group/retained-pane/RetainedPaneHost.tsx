import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { SYNC_FIT_PANES_EVENT } from '@/constants/terminal'
import { tabGroupBodyAnchorName } from './tab-group-body-anchor'
import { subscribeTabGroupBodyRect, type TabGroupBodyRect } from './tab-group-body-geometry'
import { useTabGroupOverlayFrame } from './use-tab-group-overlay-frame'

const HAS_CSS_ANCHOR_POSITIONING =
  typeof CSS !== 'undefined' &&
  CSS.supports('position-anchor', '--orca-terminal-overlay-probe') &&
  CSS.supports('top', 'anchor(--orca-terminal-overlay-probe top)') &&
  CSS.supports('width', 'anchor-size(--orca-terminal-overlay-probe width)')
const MIN_OVERLAY_FIT_WIDTH_PX = 48
const MIN_OVERLAY_FIT_HEIGHT_PX = 24

function shouldUseCssAnchorPositioning(): boolean {
  return (
    HAS_CSS_ANCHOR_POSITIONING &&
    (globalThis as { __ORCA_WEB_CLIENT__?: boolean }).__ORCA_WEB_CLIENT__ !== true
  )
}

type RetainedPaneHostProps = {
  worktreeId: string
  groupId: string | undefined
  isVisible: boolean
  measureWhileHidden?: boolean
  fitTerminal?: boolean
  /** Outside its group's DOM, so it carries the group's unfocused state for its own styling. */
  unfocusedSplitGroup?: boolean
  onFocusOwningGroup?: (groupId: string) => void
  onActivate?: () => boolean
  /** Called with the host each time it turns visible, including when it mounts visible. */
  onShown?: (host: HTMLElement) => void
  children: React.ReactNode
  'data-terminal-overlay-tab-id'?: string
  'data-structured-agent-session-overlay-tab-id'?: string
}

export function RetainedPaneHost({
  worktreeId,
  groupId,
  isVisible,
  measureWhileHidden = false,
  fitTerminal = false,
  unfocusedSplitGroup = false,
  onFocusOwningGroup,
  onActivate,
  onShown,
  children,
  ...identity
}: RetainedPaneHostProps): React.JSX.Element {
  const anchorName = groupId !== undefined ? tabGroupBodyAnchorName(groupId) : undefined
  const overlayRef = useRef<HTMLDivElement | null>(null)
  const [measuredFallbackRect, setMeasuredFallbackRect] = useState<TabGroupBodyRect | null>(null)
  // Why: a hidden host renders display:none, so it has no use for group geometry until shown.
  const measuresFallbackRect =
    groupId !== undefined && !shouldUseCssAnchorPositioning() && (isVisible || measureWhileHidden)
  // Measure before mounting child xterms: child layout effects run first and would fit a placeholder rectangle.
  const [awaitsFirstFallbackRect, setAwaitsFirstFallbackRect] = useState(measuresFallbackRect)
  useLayoutEffect(() => {
    const container = overlayRef.current?.parentElement
    if (!measuresFallbackRect || groupId === undefined || !container) {
      setAwaitsFirstFallbackRect(false)
      return
    }
    return subscribeTabGroupBodyRect(groupId, container, (rect) => {
      setMeasuredFallbackRect(rect)
      setAwaitsFirstFallbackRect(false)
    })
  }, [groupId, measuresFallbackRect])

  useLayoutEffect(() => {
    if (!fitTerminal || !isVisible || !anchorName) {
      return
    }
    const dispatchFitIfMeasurable = (): void => {
      const rect = overlayRef.current?.getBoundingClientRect()
      if (
        !rect ||
        rect.width < MIN_OVERLAY_FIT_WIDTH_PX ||
        rect.height < MIN_OVERLAY_FIT_HEIGHT_PX
      ) {
        return
      }
      window.dispatchEvent(new Event(SYNC_FIT_PANES_EVENT))
    }

    // Wait for real overlay dimensions after visibility changes so PTYs cannot remain fitted to a stale tiny width.
    const frameId = requestAnimationFrame(() => {
      dispatchFitIfMeasurable()
    })
    const retryId = window.setTimeout(() => {
      dispatchFitIfMeasurable()
    }, 50)
    const settledRetryId = window.setTimeout(() => {
      dispatchFitIfMeasurable()
    }, 150)
    return () => {
      cancelAnimationFrame(frameId)
      window.clearTimeout(retryId)
      window.clearTimeout(settledRetryId)
    }
  }, [anchorName, fitTerminal, isVisible, measuredFallbackRect])

  const style: React.CSSProperties = useMemo(
    () =>
      anchorName && shouldUseCssAnchorPositioning()
        ? {
            position: 'absolute',
            positionAnchor: anchorName,
            // An unresolved anchor must stay clipped instead of painting a content-sized pane.
            top: `anchor(${anchorName} top, 0px)`,
            left: `anchor(${anchorName} left, 0px)`,
            width: `anchor-size(${anchorName} width, 0px)`,
            height: `anchor-size(${anchorName} height, 0px)`,
            display: isVisible || measureWhileHidden ? 'flex' : 'none',
            opacity: isVisible ? 1 : 0,
            pointerEvents: isVisible ? 'auto' : 'none'
          }
        : anchorName
          ? {
              // Without CSS anchors, measure the group body so terminals fit real geometry without covering its tab strip.
              position: 'absolute',
              top: measuredFallbackRect?.top ?? 32,
              left: measuredFallbackRect?.left ?? 0,
              width: measuredFallbackRect?.width ?? '100%',
              height: measuredFallbackRect?.height ?? 'calc(100% - 32px)',
              display: isVisible || measureWhileHidden ? 'flex' : 'none',
              opacity: isVisible ? 1 : 0,
              pointerEvents: isVisible ? 'auto' : 'none'
            }
          : {
              position: 'absolute',
              top: 0,
              left: 0,
              width: 0,
              height: 0,
              display: 'none',
              pointerEvents: 'none'
            },
    [anchorName, isVisible, measuredFallbackRect, measureWhileHidden]
  )
  useLayoutEffect(() => {
    if (isVisible && overlayRef.current) {
      onShown?.(overlayRef.current)
    }
  }, [isVisible, onShown])
  const focusGroup = useCallback(() => {
    if (groupId !== undefined && onFocusOwningGroup) {
      onFocusOwningGroup(groupId)
    }
  }, [groupId, onFocusOwningGroup])

  const onInteractionCapture = onActivate
    ? (event: React.SyntheticEvent<HTMLDivElement>) => {
        if (event.target === event.currentTarget) {
          if (event.type === 'focus') {
            return
          }
          if ('key' in event) {
            if (event.key === 'Tab') {
              // Skip the refused pane's controls during the browser's default Tab traversal.
              const card = event.currentTarget.firstElementChild
              if (card instanceof HTMLElement && !card.inert) {
                card.inert = true
                requestAnimationFrame(() => {
                  card.inert = false
                })
              }
            } else if (event.key !== 'Escape') {
              event.preventDefault()
              event.stopPropagation()
            }
            return
          }
        }
        if (onActivate()) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        // Keep typing out of both composers after an activation refusal.
        event.currentTarget.focus({ preventScroll: true })
      }
    : undefined
  const paneFrame = useTabGroupOverlayFrame(worktreeId, groupId)

  return (
    <div
      ref={overlayRef}
      style={style}
      // Pane-local layers cannot compete with app notifications or escape their split rectangle.
      className="isolate z-10 min-h-0 min-w-0 overflow-hidden"
      data-retained-pane-host=""
      data-unfocused-split-group={unfocusedSplitGroup ? '' : undefined}
      {...paneFrame}
      {...identity}
      inert={!isVisible}
      aria-hidden={!isVisible}
      onPointerDown={focusGroup}
      data-pane-activation-guard={onInteractionCapture ? '' : undefined}
      tabIndex={onInteractionCapture ? -1 : undefined}
      onPointerDownCapture={onInteractionCapture}
      onClickCapture={onInteractionCapture}
      onDropCapture={onInteractionCapture}
      onContextMenuCapture={onInteractionCapture}
      onKeyDownCapture={onInteractionCapture}
      onBeforeInputCapture={onInteractionCapture}
      onFocusCapture={onInteractionCapture ?? focusGroup}
    >
      {awaitsFirstFallbackRect ? null : children}
    </div>
  )
}

import { useEffect, useState } from 'react'
import { PanelDragHandleBand } from '@/components/pane-resize/PaneSplitResizeHandle'
import { clampSidebarResizeWidth, useSidebarResize } from '@/hooks/useSidebarResize'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { setModPaneWidth, useModPaneWidth } from './mod-pane-width-preference'

// The panel's own class keeps the same two limits while the window resizes.
const MIN_WIDTH = 224
const MIN_CHAT_WIDTH = 320
const KEY_STEP = 16
const KEY_BIG_STEP = 64

const panelWidth = (handle: HTMLElement): number => handle.parentElement?.offsetWidth ?? MIN_WIDTH

function maxPanelWidth(handle: HTMLElement): number {
  const row = handle.parentElement?.parentElement
  return Math.max(MIN_WIDTH, (row?.clientWidth ?? 0) - MIN_CHAT_WIDTH)
}

function applyPanelWidth(handle: HTMLElement, width: number): void {
  if (handle.parentElement) {
    handle.parentElement.style.width = width > 0 ? `${width}px` : ''
  }
}

function keyedWidth(
  { key, shiftKey }: React.KeyboardEvent,
  width: number,
  max: number
): number | null {
  const step = shiftKey ? KEY_BIG_STEP : KEY_STEP
  switch (key) {
    case 'ArrowLeft':
      return width + step
    case 'ArrowRight':
      return width - step
    case 'Home':
      return MIN_WIDTH
    case 'End':
      return max
    default:
      return null
  }
}

/** The mod panel's left edge: drag it, or use the arrow keys; a double-click restores its own width. */
export function NativeChatModPaneResizeHandle(): React.JSX.Element {
  const t = useTranslate()
  const saved = useModPaneWidth()
  const [limits, setLimits] = useState({ now: MIN_WIDTH, max: MIN_WIDTH })
  const { containerRef, isResizing, onResizeStart } = useSidebarResize<HTMLDivElement>({
    isOpen: true,
    // 0: no width of the person's, so the panel keeps its own.
    width: saved ?? 0,
    minWidth: MIN_WIDTH,
    maxWidth: Infinity,
    deltaSign: -1,
    setWidth: setModPaneWidth,
    measureStartSize: panelWidth,
    measureMaxSize: maxPanelWidth,
    applyRenderedSize: applyPanelWidth
  })
  // The drawn width: the panel's class may hold it below the saved one.
  useEffect(() => {
    const handle = containerRef.current
    const panel = handle?.parentElement
    if (!handle || !panel) {
      return
    }
    const observer = new ResizeObserver(() => {
      const now = panelWidth(handle)
      const max = maxPanelWidth(handle)
      setLimits((last) => (last.now === now && last.max === max ? last : { now, max }))
    })
    observer.observe(panel)
    if (panel.parentElement) {
      observer.observe(panel.parentElement)
    }
    return () => observer.disconnect()
  }, [containerRef])
  return (
    <div
      ref={containerRef}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t(
        'auto.components.browser.pane.BrowserExtensionSidePanelDock.resize',
        'Resize side panel'
      )}
      aria-valuemin={MIN_WIDTH}
      aria-valuemax={limits.max}
      aria-valuenow={limits.now}
      aria-valuetext={`${limits.now}px`}
      className={cn(
        'panel-drag-handle is-vertical is-edge-left absolute top-0 left-0 z-20 h-full w-1 cursor-col-resize outline-none [-webkit-app-region:no-drag] @max-[544px]:hidden',
        isResizing && 'is-dragging'
      )}
      onMouseDown={(event) => {
        if (event.button !== 0) {
          return
        }
        // A drag's overlay takes the release, so no double-click event ever arrives here.
        if (event.detail === 2) {
          event.preventDefault()
          setModPaneWidth(null)
        } else {
          onResizeStart(event)
        }
      }}
      onFocus={(event) => {
        // The edge is Orca's: focusing it does not hand the keyboard to the pane.
        event.stopPropagation()
      }}
      onKeyDown={(event) => {
        if (isResizing || event.metaKey || event.ctrlKey || event.altKey) {
          return
        }
        const handle = event.currentTarget
        const max = maxPanelWidth(handle)
        const next = keyedWidth(event, panelWidth(handle), max)
        if (next === null) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        setModPaneWidth(clampSidebarResizeWidth(next, MIN_WIDTH, max))
      }}
    >
      <PanelDragHandleBand />
    </div>
  )
}

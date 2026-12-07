// The right sidebar's resize edge: a pointer drag, or keyboard resizing as a separator. Arrow moves 16px,
// Shift+Arrow 64px, Home and End go to the narrowest and widest. The sidebar sits on the right, so Left widens it.
import { useCallback } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { PanelDragHandleBand } from '../../pane-resize/PaneSplitResizeHandle'
import { RIGHT_SIDEBAR_MIN_WIDTH } from './right-sidebar-width'

const KEY_STEP_PX = 16
const KEY_BIG_STEP_PX = 64

/** The width a key on the sidebar's resize handle asks for, or null when the key doesn't resize. */
function rightSidebarKeyboardWidth(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey'>,
  width: number,
  minWidth: number,
  maxWidth: number
): number | null {
  const step = event.shiftKey ? KEY_BIG_STEP_PX : KEY_STEP_PX
  const target =
    event.key === 'ArrowLeft'
      ? width + step
      : event.key === 'ArrowRight'
        ? width - step
        : event.key === 'Home'
          ? minWidth
          : event.key === 'End'
            ? maxWidth
            : null
  return target === null ? null : Math.min(maxWidth, Math.max(minWidth, target))
}

/** A pointer drag's draft-width callback that keeps the handle's read-out current; the store commits on release. */
export function useAnnouncedRightSidebarDraftWidth(
  handleRef: React.RefObject<HTMLDivElement | null>
): (width: number) => void {
  return useCallback(
    (width: number) => {
      handleRef.current?.setAttribute('aria-valuenow', String(Math.round(width)))
      handleRef.current?.setAttribute('aria-valuetext', `${Math.round(width)}px`)
    },
    [handleRef]
  )
}

export function RightSidebarResizeHandle({
  handleRef,
  isResizing,
  width,
  maxWidth,
  onResizeStart,
  onWidthChange
}: {
  handleRef: React.RefObject<HTMLDivElement | null>
  isResizing: boolean
  width: number
  maxWidth: number
  onResizeStart: (event: React.MouseEvent) => void
  onWidthChange: (width: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      ref={handleRef}
      className={cn(
        // Why no-drag: the handle's top runs through the titlebar's drag region, which would take the press.
        'panel-drag-handle is-vertical is-edge-left absolute top-0 left-0 z-20 h-full w-1 cursor-col-resize [-webkit-app-region:no-drag]',
        isResizing && 'is-dragging'
      )}
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={t('components.paneResize.resizeSidebar', 'Resize sidebar')}
      aria-valuemin={RIGHT_SIDEBAR_MIN_WIDTH}
      aria-valuemax={Math.round(maxWidth)}
      aria-valuenow={Math.round(width)}
      aria-valuetext={`${Math.round(width)}px`}
      onMouseDown={(event) => {
        if (document.activeElement === event.currentTarget) {
          event.currentTarget.blur()
        }
        onResizeStart(event)
      }}
      onKeyDown={(event) => {
        // Modified arrows belong to app and OS shortcuts; a pointer drag in progress owns the width.
        if (isResizing || event.metaKey || event.ctrlKey || event.altKey) {
          return
        }
        const next = rightSidebarKeyboardWidth(event, width, RIGHT_SIDEBAR_MIN_WIDTH, maxWidth)
        if (next === null) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        if (next !== width) {
          onWidthChange(next)
        }
      }}
    >
      <PanelDragHandleBand />
    </div>
  )
}

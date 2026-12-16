// The right sidebar's resize edge: a pointer drag, or keyboard resizing as a separator. Arrow moves 16px,
// Shift+Arrow 64px, Home and End go to the minimum and maximum size.
import { useCallback } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { PanelDragHandleBand } from '../../pane-resize/PaneSplitResizeHandle'
import { RIGHT_SIDEBAR_MIN_WIDTH } from './right-sidebar-width'

const KEY_STEP_PX = 16
const KEY_BIG_STEP_PX = 64

/** The size a key on the sidebar's resize handle asks for, or null when the key doesn't resize. */
function rightSidebarKeyboardSize(
  event: Pick<KeyboardEvent, 'key' | 'shiftKey'>,
  size: number,
  minSize: number,
  maxSize: number,
  bottom: boolean
): number | null {
  const step = event.shiftKey ? KEY_BIG_STEP_PX : KEY_STEP_PX
  const target =
    event.key === (bottom ? 'ArrowUp' : 'ArrowLeft')
      ? size + step
      : event.key === (bottom ? 'ArrowDown' : 'ArrowRight')
        ? size - step
        : event.key === 'Home'
          ? minSize
          : event.key === 'End'
            ? maxSize
            : null
  return target === null ? null : Math.min(maxSize, Math.max(minSize, target))
}

/** A pointer drag's draft-size callback that keeps the handle's read-out current; the store commits on release. */
export function useSizeReadout(
  handleRef: React.RefObject<HTMLDivElement | null>
): (size: number) => void {
  return useCallback(
    (size: number) => {
      handleRef.current?.setAttribute('aria-valuenow', String(Math.round(size)))
      handleRef.current?.setAttribute('aria-valuetext', `${Math.round(size)}px`)
    },
    [handleRef]
  )
}

export function RightSidebarResizeHandle({
  bottom,
  handleRef,
  isResizing,
  size,
  maxSize,
  onResizeStart,
  onSizeChange
}: {
  handleRef: React.RefObject<HTMLDivElement | null>
  bottom: boolean
  isResizing: boolean
  size: number
  maxSize: number
  onResizeStart: (event: React.MouseEvent) => void
  onSizeChange: (size: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      ref={handleRef}
      className={cn(
        // Why no-drag: the handle's top runs through the titlebar's drag region, which would take the press.
        'panel-drag-handle absolute top-0 left-0 z-20 [-webkit-app-region:no-drag]',
        bottom
          ? 'is-horizontal w-full h-1 cursor-row-resize'
          : 'is-vertical is-edge-left h-full w-1 cursor-col-resize',
        isResizing && 'is-dragging'
      )}
      role="separator"
      tabIndex={0}
      aria-orientation={bottom ? 'horizontal' : 'vertical'}
      aria-label={t('components.paneResize.resizeSidebar', 'Resize sidebar')}
      aria-valuemin={RIGHT_SIDEBAR_MIN_WIDTH}
      aria-valuemax={Math.round(maxSize)}
      aria-valuenow={Math.round(size)}
      aria-valuetext={`${Math.round(size)}px`}
      onMouseDown={(event) => {
        if (document.activeElement === event.currentTarget) {
          event.currentTarget.blur()
        }
        onResizeStart(event)
      }}
      onKeyDown={(event) => {
        // Modified arrows belong to app and OS shortcuts; a pointer drag in progress owns the size.
        if (isResizing || event.metaKey || event.ctrlKey || event.altKey) {
          return
        }
        const next = rightSidebarKeyboardSize(event, size, RIGHT_SIDEBAR_MIN_WIDTH, maxSize, bottom)
        if (next === null) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        if (next !== size) {
          onSizeChange(next)
        }
      }}
    >
      <PanelDragHandleBand />
    </div>
  )
}

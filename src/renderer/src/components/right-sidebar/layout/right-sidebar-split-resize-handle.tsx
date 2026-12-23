import React, { useCallback, useEffect, useRef, useState } from 'react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  DEFAULT_RIGHT_SIDEBAR_SPLIT_RATIO,
  MAX_RIGHT_SIDEBAR_SPLIT_RATIO,
  MIN_RIGHT_SIDEBAR_SPLIT_RATIO
} from '../../../../../shared/ui-chrome/right-sidebar-split'
import { acquireWebviewsDragPassthrough } from '../../browser-pane/host-guest/drag/webview-drag-passthrough'
import { PanelDragHandleBand } from '../../pane-resize/PaneSplitResizeHandle'

const KEY_STEP = 0.02
const KEY_BIG_STEP = 0.1
const MIN_PANE_HEIGHT_PX = 96

function clampRatioForContainer(ratio: number, containerHeight: number): number {
  const minByPx = containerHeight > 0 ? MIN_PANE_HEIGHT_PX / containerHeight : 0
  const min = Math.min(0.45, Math.max(MIN_RIGHT_SIDEBAR_SPLIT_RATIO, minByPx))
  const max = Math.max(0.55, Math.min(MAX_RIGHT_SIDEBAR_SPLIT_RATIO, 1 - minByPx))
  return Math.min(max, Math.max(min, ratio))
}

export function RightSidebarSplitResizeHandle({
  containerRef,
  ratio,
  onRatioChange
}: {
  containerRef: React.RefObject<HTMLDivElement | null>
  ratio: number
  onRatioChange: (ratio: number) => void
}): React.JSX.Element {
  const t = useTranslate()
  const [dragging, setDragging] = useState(false)
  const cleanupRef = useRef<(() => void) | null>(null)

  useEffect(() => () => cleanupRef.current?.(), [])

  const onMouseDown = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (event.button !== 0) {
        return
      }
      event.preventDefault()
      event.stopPropagation()
      const container = containerRef.current
      if (!container) {
        return
      }
      if (document.activeElement === event.currentTarget) {
        event.currentTarget.blur()
      }

      const releasePassthrough = acquireWebviewsDragPassthrough()
      setDragging(true)

      const onMouseMove = (moveEvent: MouseEvent): void => {
        const rect = container.getBoundingClientRect()
        if (rect.height <= 0) {
          return
        }
        const nextRatio = clampRatioForContainer(
          (moveEvent.clientY - rect.top) / rect.height,
          rect.height
        )
        onRatioChange(nextRatio)
      }

      const stop = (): void => {
        window.removeEventListener('mousemove', onMouseMove)
        window.removeEventListener('mouseup', stop)
        window.removeEventListener('blur', stop)
        releasePassthrough()
        setDragging(false)
        cleanupRef.current = null
      }

      cleanupRef.current = stop
      window.addEventListener('mousemove', onMouseMove)
      window.addEventListener('mouseup', stop)
      window.addEventListener('blur', stop)
    },
    [containerRef, onRatioChange]
  )

  const percent = Math.round(ratio * 100)

  return (
    <div
      data-right-sidebar-split-handle=""
      role="separator"
      tabIndex={0}
      aria-orientation="horizontal"
      aria-label={t(
        'auto.components.right.sidebar.split.resizePanels',
        'Resize stacked sidebar panels'
      )}
      aria-valuemin={Math.round(MIN_RIGHT_SIDEBAR_SPLIT_RATIO * 100)}
      aria-valuemax={Math.round(MAX_RIGHT_SIDEBAR_SPLIT_RATIO * 100)}
      aria-valuenow={percent}
      aria-valuetext={`${percent}%`}
      className={cn(
        'panel-drag-handle is-horizontal is-gutter relative z-20 h-px w-full shrink-0 cursor-row-resize select-none',
        dragging && 'is-dragging'
      )}
      onMouseDown={onMouseDown}
      onDoubleClick={() => onRatioChange(DEFAULT_RIGHT_SIDEBAR_SPLIT_RATIO)}
      onKeyDown={(event) => {
        if (dragging || event.metaKey || event.ctrlKey || event.altKey) {
          return
        }
        const step = event.shiftKey ? KEY_BIG_STEP : KEY_STEP
        let target: number | null = null
        if (event.key === 'ArrowUp') {
          target = ratio - step
        } else if (event.key === 'ArrowDown') {
          target = ratio + step
        } else if (event.key === 'Home') {
          target = MIN_RIGHT_SIDEBAR_SPLIT_RATIO
        } else if (event.key === 'End') {
          target = MAX_RIGHT_SIDEBAR_SPLIT_RATIO
        }
        if (target === null) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        const height = containerRef.current?.getBoundingClientRect().height ?? 0
        onRatioChange(clampRatioForContainer(target, height))
      }}
    >
      {/* Invisible 10px grab zone over the 1px seam so dragging and double-click reset do not need pixel precision. */}
      <span
        aria-hidden="true"
        className="absolute inset-x-0 -top-[5px] -bottom-[5px] cursor-row-resize"
      />
      <PanelDragHandleBand />
    </div>
  )
}

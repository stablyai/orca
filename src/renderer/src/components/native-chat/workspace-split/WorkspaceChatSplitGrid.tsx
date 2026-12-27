import { useCallback, useEffect, useRef, useState, type PointerEvent, type ReactNode } from 'react'
import { acquireWebviewsDragPassthrough } from '@/lib/browser/guest/webview-drag-passthrough'
import { PanelDragHandleBand } from '@/components/pane-resize/PaneSplitResizeHandle'
import { useTranslate } from '@/i18n/use-translate'
import type { fitChatGrid } from './chat-grid-fit'
import { observeElementResize } from '@/lib/dom/shared-resize-observer'
import { cn } from '@/lib/class-names'
import { useWorkspaceChatSplitStore, type WorkspaceChatSplit } from './workspace-chat-split'

const SNAP_PX = 6

type Axis = 'columns' | 'rows'
type Drag = {
  pointerId: number
  axis: Axis
  index: number
  offset: number
  start: number
  position: number
  saved: number
}

// Positions exclude the 1px gutters. Adjacent tracks share one boundary, even in a partial row.
function trackFloor(count: number, minimum: number, extent: number | undefined) {
  const available = Math.max(extent ?? minimum, minimum) - count + 1
  return Math.max(0.5, (minimum - count + 1) / available) / count
}

function tracks(
  count: number,
  saved: readonly number[] | undefined,
  drag: Drag | null,
  floor: number
): number[] {
  // Leave saved ratios intact while a pane is too small to use them.
  const fits = saved?.every((edge, i) => i === 0 || edge - saved[i - 1]! >= floor - 1e-10)
  const edges = saved && fits ? [...saved] : Array.from({ length: count + 1 }, (_, i) => i / count)
  if (drag && drag.index < count) {
    const i = drag.index
    edges[i] = Math.max(edges[i - 1]! + floor, Math.min(edges[i + 1]! - floor, drag.position))
  }
  return edges
}

function template(edges: number[]): string {
  return edges
    .slice(1)
    .map((end, i) => `minmax(0, ${(end - edges[i]!) * 100}fr)`)
    .join(' ')
}

function captureDividerPointer(
  handle: HTMLDivElement,
  pointerId: number,
  stopDrag: () => void
): () => void {
  handle.setPointerCapture(pointerId)
  const releaseGuests = acquireWebviewsDragPassthrough()
  // A keyboard reset or expansion can replace the split before pointerup.
  const unsubscribe = useWorkspaceChatSplitStore.subscribe(stopDrag)
  const grid = handle.parentElement!
  const { clientWidth, clientHeight } = grid
  const unobserve = observeElementResize(grid, () => {
    if (grid.clientWidth !== clientWidth || grid.clientHeight !== clientHeight) {
      stopDrag()
    }
  })
  const cancelOnEscape = (key: KeyboardEvent) => {
    if (key.key === 'Escape') {
      key.preventDefault()
      key.stopPropagation()
      stopDrag()
    }
  }
  const cancelWhenHidden = () => {
    if (document.visibilityState === 'hidden') {
      stopDrag()
    }
  }
  const cleanup = () => {
    unobserve()
    unsubscribe()
    releaseGuests()
    window.removeEventListener('blur', stopDrag)
    window.removeEventListener('keydown', cancelOnEscape, true)
    document.removeEventListener('visibilitychange', cancelWhenHidden)
    try {
      if (handle.hasPointerCapture(pointerId)) {
        handle.releasePointerCapture(pointerId)
      }
    } catch {
      // Chromium can drop capture before the unmount cleanup runs.
    }
  }
  window.addEventListener('blur', stopDrag)
  window.addEventListener('keydown', cancelOnEscape, true)
  document.addEventListener('visibilitychange', cancelWhenHidden)
  return cleanup
}

function useDividerDrag() {
  const [drag, setDrag] = useState<Drag | null>(null)
  const releaseDrag = useRef<(() => void) | null>(null)
  const stopDrag = useCallback(() => {
    const release = releaseDrag.current
    releaseDrag.current = null
    release?.()
    setDrag(null)
  }, [])
  useEffect(() => () => releaseDrag.current?.(), [])
  return { drag, setDrag, releaseDrag, stopDrag }
}

export function WorkspaceChatSplitGrid({
  split,
  grid,
  size,
  children
}: {
  grid: ReturnType<typeof fitChatGrid>
  size: { width: number; height: number } | null
  split: WorkspaceChatSplit
  children: ReactNode
}) {
  const t = useTranslate()
  const { drag, setDrag, releaseDrag, stopDrag } = useDividerDrag()
  const { columns, rows, minWidth, minHeight, fits } = grid
  const emptyCells = columns * rows - split.panes.length
  const columnFloor = trackFloor(columns, minWidth, size?.width)
  const rowFloor = trackFloor(rows, minHeight, size?.height)
  const visibleSizes = fits && !split.expanded ? split.dividers : undefined
  const x = tracks(
    columns,
    visibleSizes?.columns,
    drag?.axis === 'columns' ? drag : null,
    columnFloor
  )
  const y = tracks(rows, visibleSizes?.rows, drag?.axis === 'rows' ? drag : null, rowFloor)

  function dividers(axis: Axis, edges: number[]) {
    const column = axis === 'columns'
    const total = edges.length - 1
    const floor = column ? columnFloor : rowFloor
    return edges.slice(1, -1).map((position, i) => {
      const index = i + 1
      const min = edges[index - 1]! + floor
      const max = edges[index + 1]! - floor
      const clamp = (value: number) => Math.max(min, Math.min(max, value))
      const active = drag?.axis === axis && drag.index === index
      const equal = index / total
      const saved = active ? drag.saved : position
      const commit = (value: number) => {
        const clamped = clamp(Math.abs(value - equal) < 1e-10 ? equal : value)
        if (clamped === saved) {
          return
        }
        const next = edges.slice()
        next[index] = clamped
        const sizes = { ...split.dividers }
        if (next.every((edge, n) => edge === n / total)) {
          delete sizes[axis]
        } else {
          sizes[axis] = next
        }
        useWorkspaceChatSplitStore.setState({
          split: { ...split, dividers: sizes.columns || sizes.rows ? sizes : undefined }
        })
      }
      const pointerPosition = (event: PointerEvent<HTMLDivElement>, gesture: Drag) => {
        // Returning to the starting coordinate must preview the saved ratio, even inside the snap zone.
        const coordinate = column ? event.clientX : event.clientY
        if (coordinate === gesture.start) {
          return saved
        }
        const rect = event.currentTarget.parentElement!.getBoundingClientRect()
        const available = (column ? rect.width : rect.height) - (total - 1)
        if (available <= 0) {
          return saved
        }
        const edge = coordinate - (column ? rect.left : rect.top) - i - gesture.offset
        // Keep fractional equal positions reachable even during fine adjustment.
        const tolerance = event.altKey ? 0.5 : SNAP_PX
        return clamp(Math.abs(edge - equal * available) <= tolerance ? equal : edge / available)
      }
      const percent = Math.round(position * 100)
      return (
        <div
          key={`${axis}-${split.panes[column ? index : index * columns]!.worktreeId}`}
          role="separator"
          tabIndex={0}
          aria-description={t(
            'workspaceChatSplit.resetDivider',
            'Double-click or press Enter to reset this divider'
          )}
          onDoubleClick={() => commit(equal)}
          aria-label={
            column
              ? t('workspaceChatSplit.resizeColumn', 'Resize chat column {{number}}', {
                  number: index
                })
              : t('workspaceChatSplit.resizeRow', 'Resize chat row {{number}}', { number: index })
          }
          aria-orientation={column ? 'vertical' : 'horizontal'}
          aria-valuemin={Math.round(min * 100)}
          aria-valuemax={Math.round(max * 100)}
          aria-valuenow={percent}
          aria-valuetext={`${percent}%`}
          className={cn(
            'tab-group-split-resize-handle is-gutter panel-drag-handle touch-none',
            column ? 'is-vertical' : 'is-horizontal',
            active && 'is-dragging'
          )}
          style={
            column
              ? { position: 'absolute', gridColumn: `${index} / span 1`, insetBlock: 0, right: -1 }
              : { position: 'absolute', gridRow: `${index} / span 1`, insetInline: 0, bottom: -1 }
          }
          onPointerDown={(event) => {
            if (releaseDrag.current || event.button !== 0 || !event.isPrimary) {
              return
            }
            event.preventDefault()
            const handle = event.currentTarget
            const pointerId = event.pointerId
            releaseDrag.current = captureDividerPointer(handle, pointerId, stopDrag)
            const rect = handle.getBoundingClientRect()
            const start = column ? event.clientX : event.clientY
            const offset = start - (column ? rect.left : rect.top)
            setDrag({ pointerId, axis, index, position, saved: position, offset, start })
          }}
          onPointerMove={(event) => {
            if (active && event.pointerId === drag.pointerId) {
              if (event.buttons === 0) {
                stopDrag()
              } else {
                setDrag({ ...drag, position: pointerPosition(event, drag) })
              }
            }
          }}
          onPointerUp={(event) => {
            if (active && event.pointerId === drag.pointerId && releaseDrag.current) {
              const value = pointerPosition(event, drag)
              stopDrag()
              commit(value)
            }
          }}
          onPointerCancel={(event) => {
            if (active && event.pointerId === drag.pointerId) {
              stopDrag()
            }
          }}
          onLostPointerCapture={(event) => {
            if (active && event.pointerId === drag.pointerId) {
              stopDrag()
            }
          }}
          onKeyDown={(event) => {
            if (drag || event.metaKey || event.ctrlKey || event.altKey) {
              return
            }
            const step = event.shiftKey ? 0.1 : 0.02
            const targets: Record<string, number> = {
              [column ? 'ArrowLeft' : 'ArrowUp']: position - step,
              [column ? 'ArrowRight' : 'ArrowDown']: position + step,
              Home: min,
              End: max,
              Enter: equal
            }
            const target = targets[event.key]
            if (typeof target !== 'number') {
              return
            }
            event.preventDefault()
            event.stopPropagation()
            commit(target)
          }}
        >
          <div className="tab-group-split-grab" />
          <PanelDragHandleBand />
        </div>
      )
    })
  }

  return (
    <div
      className={
        split.expanded
          ? 'flex h-full'
          : 'relative grid h-full gap-px bg-[var(--split-divider-setting,var(--split-divider))]'
      }
      style={
        split.expanded
          ? undefined
          : { gridTemplateColumns: template(x), gridTemplateRows: template(y) }
      }
    >
      {children}
      {!split.expanded && emptyCells > 0 && (
        <div
          aria-hidden="true"
          className="bg-background"
          style={{ gridColumn: `span ${emptyCells}` }}
        />
      )}
      {!split.expanded && fits && dividers('columns', x)}
      {!split.expanded && fits && dividers('rows', y)}
    </div>
  )
}

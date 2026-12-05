import { useEffect, useRef, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import {
  getGitGraphColumnBounds,
  type GitGraphColumnKey,
  type ResolvedGitGraphColumnWidths
} from './git-graph-columns'
import { GIT_GRAPH_HEADER_HEIGHT } from './use-git-graph-viewport'

type DragState = {
  pointerId: number
  startX: number
  moved: boolean
}

function usePointerDrag({
  onDragStart,
  onDraftDelta,
  onCommitDelta,
  onCancelDrag
}: {
  onDragStart: () => void
  onDraftDelta: (delta: number) => void
  onCommitDelta: (delta: number) => void
  onCancelDrag: () => void
}) {
  const dragRef = useRef<DragState | null>(null)
  const frameRef = useRef<number | null>(null)
  const pendingDeltaRef = useRef(0)
  const [resizing, setResizing] = useState(false)

  useEffect(
    () => () => {
      if (frameRef.current !== null) {
        cancelAnimationFrame(frameRef.current)
      }
    },
    []
  )

  const finish = (event: React.PointerEvent<HTMLDivElement>, cancelled: boolean): void => {
    const active = dragRef.current
    if (!active || event.pointerId !== active.pointerId) {
      return
    }
    dragRef.current = null
    setResizing(false)
    if (frameRef.current !== null) {
      cancelAnimationFrame(frameRef.current)
      frameRef.current = null
    }
    try {
      if (event.currentTarget.hasPointerCapture(active.pointerId)) {
        event.currentTarget.releasePointerCapture(active.pointerId)
      }
    } catch {
      // Ignore capture release errors on detached elements.
    }
    if (cancelled || !active.moved) {
      onCancelDrag()
      return
    }
    onCommitDelta(pendingDeltaRef.current)
  }

  return {
    resizing,
    pointerProps: {
      onPointerDown: (event: React.PointerEvent<HTMLDivElement>) => {
        if (event.button !== 0 || dragRef.current !== null) {
          return
        }
        event.preventDefault()
        event.stopPropagation()
        onDragStart()
        try {
          event.currentTarget.setPointerCapture(event.pointerId)
        } catch {
          // Synthetic or detached pointer events may reject capture.
        }
        dragRef.current = { pointerId: event.pointerId, startX: event.clientX, moved: false }
        pendingDeltaRef.current = 0
        setResizing(true)
      },
      onPointerMove: (event: React.PointerEvent<HTMLDivElement>) => {
        const active = dragRef.current
        if (!active || event.pointerId !== active.pointerId) {
          return
        }
        const delta = event.clientX - active.startX
        if (!active.moved && delta === 0) {
          return
        }
        active.moved = true
        pendingDeltaRef.current = delta
        if (frameRef.current === null) {
          frameRef.current = requestAnimationFrame(() => {
            frameRef.current = null
            onDraftDelta(pendingDeltaRef.current)
          })
        }
      },
      onPointerUp: (event: React.PointerEvent<HTMLDivElement>) => finish(event, false),
      onPointerCancel: (event: React.PointerEvent<HTMLDivElement>) => finish(event, true),
      onLostPointerCapture: (event: React.PointerEvent<HTMLDivElement>) => finish(event, false)
    }
  }
}

export function GitGraphColumnResizeHandle({
  label,
  width,
  minWidth,
  maxWidth,
  step,
  idleVisible = true,
  onDragStart,
  onDraftDelta,
  onCommitDelta,
  onCancelDrag,
  onStep,
  onAutoFit,
  onReset
}: {
  label: string
  width: number
  minWidth: number
  maxWidth: number
  step: number
  idleVisible?: boolean
  onDragStart: () => void
  onDraftDelta: (delta: number) => void
  onCommitDelta: (delta: number) => void
  onCancelDrag: () => void
  onStep: (delta: number) => void
  onAutoFit: () => void
  onReset: () => void
}): React.JSX.Element {
  const { resizing, pointerProps } = usePointerDrag({
    onDragStart,
    onDraftDelta,
    onCommitDelta,
    onCancelDrag
  })

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={minWidth}
      aria-valuemax={Math.max(minWidth, maxWidth)}
      aria-valuenow={Math.round(width)}
      data-resizing={resizing ? 'true' : undefined}
      className="group/resizer absolute right-0 top-0 z-10 flex h-full w-2.5 translate-x-1/2 cursor-col-resize touch-none select-none items-center justify-center focus-visible:outline-none"
      {...pointerProps}
      onDoubleClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onAutoFit()
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          const direction = event.key === 'ArrowLeft' ? -1 : 1
          onStep(direction * (event.shiftKey ? step * 4 : step))
        } else if (event.key === 'Home') {
          event.preventDefault()
          onReset()
        } else if (event.key === 'End') {
          event.preventDefault()
          onAutoFit()
        }
      }}
    >
      <span
        aria-hidden="true"
        className={cn(
          'h-4 w-px rounded-sm transition-colors group-hover/resizer:h-full group-hover/resizer:w-0.5 group-hover/resizer:bg-foreground/75 group-focus-visible/resizer:h-full group-focus-visible/resizer:w-0.5 group-focus-visible/resizer:bg-ring',
          idleVisible ? 'bg-muted-foreground/50' : 'bg-transparent',
          resizing && 'h-full w-0.5 bg-ring'
        )}
      />
    </div>
  )
}

export function GitGraphHeaderRow({
  columns,
  resolvedWidths,
  maxGraphWidth,
  onDragStart,
  onDraftDelta,
  onCommitDelta,
  onCancelDrag,
  onStep,
  onAutoFit,
  onReset
}: {
  columns: string
  resolvedWidths: ResolvedGitGraphColumnWidths
  maxGraphWidth: number
  onDragStart: (column: GitGraphColumnKey) => void
  onDraftDelta: (column: GitGraphColumnKey, delta: number) => void
  onCommitDelta: (column: GitGraphColumnKey, delta: number) => void
  onCancelDrag: () => void
  onStep: (column: GitGraphColumnKey, delta: number) => void
  onAutoFit: (column: GitGraphColumnKey) => void
  onReset: (column: GitGraphColumnKey) => void
}): React.JSX.Element {
  const t = useTranslate()
  const columnHeaders: {
    key: GitGraphColumnKey
    label: string
    cellClass: string
    idleVisible: boolean
  }[] = [
    {
      key: 'refs',
      label: t('gitGraph.branchTag', 'Branch / Tag'),
      cellClass: 'pr-2',
      idleVisible: true
    },
    { key: 'graph', label: t('gitGraph.graph', 'Graph'), cellClass: 'px-2', idleVisible: true },
    {
      key: 'message',
      label: t('gitGraph.message', 'Message'),
      cellClass: 'px-2',
      idleVisible: true
    },
    { key: 'author', label: t('gitGraph.author', 'Author'), cellClass: 'px-2', idleVisible: true },
    { key: 'date', label: t('gitGraph.date', 'Date'), cellClass: 'pl-2', idleVisible: false }
  ]

  return (
    <div
      data-git-graph-header
      className="sticky top-0 z-10 grid select-none items-center border-b border-border bg-background px-3 text-2xs text-muted-foreground"
      style={{ height: GIT_GRAPH_HEADER_HEIGHT, gridTemplateColumns: columns }}
    >
      {columnHeaders.map(({ key, label, cellClass, idleVisible }) => {
        const bounds = getGitGraphColumnBounds(key, maxGraphWidth, resolvedWidths[key])
        return (
          <div
            key={key}
            data-git-graph-header-col={key}
            className={cn('relative flex h-full min-w-0 items-center', cellClass)}
            onDoubleClick={() => onAutoFit(key)}
          >
            <span className="truncate">{label}</span>
            <GitGraphColumnResizeHandle
              label={
                key === 'graph'
                  ? t('gitGraph.resizeColumn', 'Resize Graph column')
                  : t('gitGraph.resizeColumnNamed', 'Resize {{column}} column', { column: label })
              }
              width={resolvedWidths[key]}
              minWidth={bounds.min}
              maxWidth={bounds.max}
              step={bounds.step}
              idleVisible={idleVisible}
              onDragStart={() => onDragStart(key)}
              onDraftDelta={(delta) => onDraftDelta(key, delta)}
              onCommitDelta={(delta) => onCommitDelta(key, delta)}
              onCancelDrag={onCancelDrag}
              onStep={(delta) => onStep(key, delta)}
              onAutoFit={() => onAutoFit(key)}
              onReset={() => onReset(key)}
            />
          </div>
        )
      })}
    </div>
  )
}

export function GitGraphDetailsResizeHandle({
  label,
  width,
  minWidth,
  maxWidth,
  onDragStart,
  onDraftDelta,
  onCommitDelta,
  onCancelDrag,
  onStep,
  onReset
}: {
  label: string
  width: number
  minWidth: number
  maxWidth: number
  onDragStart: () => void
  onDraftDelta: (delta: number) => void
  onCommitDelta: (delta: number) => void
  onCancelDrag: () => void
  onStep: (delta: number) => void
  onReset: () => void
}): React.JSX.Element {
  const { resizing, pointerProps } = usePointerDrag({
    onDragStart,
    onDraftDelta,
    onCommitDelta,
    onCancelDrag
  })

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={minWidth}
      aria-valuemax={Math.max(minWidth, maxWidth)}
      aria-valuenow={Math.round(width)}
      data-resizing={resizing ? 'true' : undefined}
      className="group/resizer absolute inset-y-0 -left-1 z-10 flex w-2.5 cursor-col-resize touch-none select-none items-center justify-center focus-visible:outline-none"
      {...pointerProps}
      onDoubleClick={(event) => {
        event.preventDefault()
        event.stopPropagation()
        onReset()
      }}
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault()
          const direction = event.key === 'ArrowLeft' ? -1 : 1
          onStep(direction * (event.shiftKey ? 64 : 16))
        } else if (event.key === 'Home') {
          event.preventDefault()
          onReset()
        }
      }}
    >
      <span
        aria-hidden="true"
        className={cn(
          'h-full w-px rounded-sm bg-transparent transition-colors group-hover/resizer:w-0.5 group-hover/resizer:bg-foreground/75 group-focus-visible/resizer:w-0.5 group-focus-visible/resizer:bg-ring',
          resizing && 'w-0.5 bg-ring'
        )}
      />
    </div>
  )
}

import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react'
import { Bot, CheckCircle2, CircleHelp, GitFork, Layers, Terminal } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import type { CanvasNode, CanvasSelection } from './workflow-canvas-graph'
import { canvasStageLabel } from './pipeline-canvas-labels'
import { PipelineCanvasWires } from './PipelineCanvasWires'
import { PipelineStatusBadge } from './PipelineStatusBadge'
import { PipelineCanvasPort, canvasPortTop } from './PipelineCanvasPort'
import {
  canvasPadding,
  canvasPositionLimit,
  layoutCanvasDiagram,
  type CanvasMove,
  type CanvasMoveTarget
} from './pipeline-canvas-layout'
import type { CanvasPoint } from './pipeline-canvas-routing'
import { usePipelineCanvasGesture } from './use-pipeline-canvas-gesture'

const icons = {
  checks: CheckCircle2,
  model: Bot,
  operation: Terminal,
  parallel: GitFork,
  foreach: Layers
}

const movementKeys: Record<string, CanvasPoint> = {
  ArrowLeft: { x: -12, y: 0 },
  ArrowRight: { x: 12, y: 0 },
  ArrowUp: { x: 0, y: -12 },
  ArrowDown: { x: 0, y: 12 }
}

type CanvasInteraction = {
  ports: ReadonlySet<number>
  confirming: boolean
  onMove: (item: CanvasMove) => void
  onConnect: (source: number, target: number, restoreFocus: () => void) => void
}

function clampPoint(point: CanvasPoint) {
  const clamp = (value: number) =>
    Math.max(canvasPadding, Math.min(canvasPositionLimit, Math.round(value)))
  return { x: clamp(point.x), y: clamp(point.y) }
}

export function PipelineCanvasDiagram({
  nodes,
  entry,
  selection,
  onSelect,
  invalid,
  diagnosticSelection,
  run,
  positions: pinned,
  completed,
  zoom = 100,
  height,
  interaction
}: {
  nodes: readonly CanvasNode[]
  entry?: number
  selection?: CanvasSelection
  onSelect?: (selection: CanvasSelection) => void
  invalid?: readonly CanvasSelection[]
  diagnosticSelection?: CanvasSelection
  positions?: ReadonlyMap<string, CanvasPoint>
  completed?: CanvasPoint
  zoom?: number
  height?: number
  interaction?: CanvasInteraction
  run?: {
    stageStates: ReadonlyMap<string, string>
    state: string
    stageId?: string
    traversedEdges?: ReadonlySet<string>
  }
}) {
  const t = useTranslate()
  const region = useRef<HTMLDivElement>(null)
  const plane = useRef<HTMLDivElement>(null)
  const editing = run ? undefined : interaction
  const scale = zoom / 100
  const gesture = usePipelineCanvasGesture({
    plane,
    scale,
    canTarget: (source, target) =>
      Boolean(editing?.ports.has(target) && nodes[target].key !== source),
    move: editing && ((item) => editing.onMove({ ...item, point: clampPoint(item.point) })),
    connect:
      editing &&
      ((key, target) => {
        const source = nodes.find(({ key: id }) => id === key)
        if (source && nodes[target]) {
          editing.onConnect(source.index, target, () =>
            region.current?.focus({ preventScroll: true })
          )
        }
      })
  })
  const moving = editing && gesture.moving
  const savedLayout = useMemo(
    () => layoutCanvasDiagram(nodes, pinned, completed),
    [nodes, pinned, completed]
  )
  const { positions, terminals, routes, planeWidth, planeHeight } = useMemo(
    () =>
      moving
        ? layoutCanvasDiagram(nodes, pinned, completed, {
            ...moving,
            point: clampPoint(moving.point)
          })
        : savedLayout,
    [nodes, pinned, completed, moving, savedLayout]
  )
  useEffect(() => {
    const scroll = region.current
    const position = diagnosticSelection && savedLayout.positions[diagnosticSelection.node]
    if (scroll && position) {
      const reveal = (start: number, size: number, offset: number, viewport: number) =>
        start < offset ? start : Math.max(offset, start + size - viewport)
      scroll.scrollTo({
        left: reveal(
          position.left * scale,
          position.width * scale,
          scroll.scrollLeft,
          scroll.clientWidth
        ),
        top: reveal(
          position.top * scale,
          position.height * scale,
          scroll.scrollTop,
          scroll.clientHeight
        )
      })
    }
  }, [diagnosticSelection, savedLayout, scale])

  function moveWithKeyboard(
    event: KeyboardEvent<HTMLButtonElement>,
    target: CanvasMoveTarget,
    position: { left: number; top: number }
  ) {
    if (!editing || gesture.wire || !Object.hasOwn(movementKeys, event.key)) {
      return
    }
    event.preventDefault()
    const delta = movementKeys[event.key]
    editing.onMove({
      target,
      point: clampPoint({ x: position.left + delta.x, y: position.top + delta.y })
    })
  }
  const invalidNodes = new Set(invalid?.map(({ node }) => node))
  const wire = editing && gesture.wire
  const movementShortcut = editing && !wire ? Object.keys(movementKeys).join(' ') : undefined
  const sourceNode = wire && nodes.find(({ key }) => key === wire.source)
  const source = sourceNode && positions[sourceNode.index]
  const target = wire?.target !== undefined && positions[wire.target]
  const cursor = target ? { x: target.left, y: target.top + canvasPortTop } : wire?.point
  const preview =
    source &&
    cursor &&
    `M ${source.left + source.width} ${source.top + canvasPortTop} L ${cursor.x} ${cursor.y}`

  return (
    <div
      className="min-w-0 space-y-2"
      onKeyDownCapture={(event) => {
        if (editing && event.key === 'Escape' && gesture.cancel()) {
          event.preventDefault()
          event.stopPropagation()
        }
      }}
    >
      {editing && !editing.confirming && (
        <div className="flex min-h-7 flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <p role="status" className="min-w-0 flex-1">
            {wire
              ? t('pipelines.canvas.chooseInput', 'Choose a destination stage for {{id}}.', {
                  id: sourceNode?.title || sourceNode?.id
                })
              : t(
                  'pipelines.canvas.connectPorts',
                  'Drag an output to a stage, or select an output and then a stage.'
                )}
          </p>
          {wire && (
            <Button variant="ghost" size="xs" onClick={gesture.cancel}>
              {t('common.cancel', 'Cancel')}
            </Button>
          )}
        </div>
      )}
      <div
        ref={region}
        className={cn(
          'min-w-0 overflow-auto rounded-md border bg-muted/40 scrollbar-sleek',
          height === undefined && 'max-h-80'
        )}
        style={{ height }}
        tabIndex={0}
        role="region"
        aria-label={
          run
            ? t('pipelines.canvas.executionGraph', 'Execution graph')
            : t('pipelines.canvas.diagram', 'Potential workflow routes')
        }
      >
        <div
          ref={plane}
          className="relative"
          style={{ width: planeWidth, height: planeHeight, zoom: scale }}
          onPointerMove={editing && gesture.onPointerMove}
          onPointerLeave={editing && gesture.onPointerLeave}
          onPointerUp={editing && gesture.onPointerUp}
          onPointerCancel={editing && gesture.onPointerCancel}
          onLostPointerCapture={editing && gesture.onPointerCancel}
        >
          <PipelineCanvasWires
            width={planeWidth}
            height={planeHeight}
            routes={routes}
            preview={preview || undefined}
            selection={selection}
            invalid={invalid}
            traversedEdges={run?.traversedEdges}
            onSelect={editing ? onSelect : undefined}
          />
          {nodes.map((node) => {
            const Icon = node.kind ? icons[node.kind] : CircleHelp
            const active = selection?.node === node.index
            const hasPorts = editing?.ports.has(node.index)
            const canTarget = Boolean(sourceNode && hasPorts && sourceNode !== node)
            const targeted = wire?.target === node.index
            const state = run?.stageStates.get(node.id)
            const position = positions[node.index]
            if (!onSelect) {
              return (
                <div
                  key={node.key}
                  className="absolute flex min-w-0 flex-col items-start justify-center gap-1 rounded-md border bg-card px-3 text-card-foreground"
                  style={position}
                  aria-current={
                    run?.stageId === node.id && !['completed', 'failed'].includes(run.state)
                      ? 'step'
                      : undefined
                  }
                >
                  <span className="w-full truncate font-mono text-xs font-medium" title={node.id}>
                    {node.title ?? node.id}
                  </span>
                  {state ? (
                    <PipelineStatusBadge state={state} />
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      {t('pipelines.canvas.notVisited', 'Not reached')}
                    </span>
                  )}
                </div>
              )
            }
            return (
              <div
                key={node.key}
                className={cn(
                  'absolute',
                  moving && 'key' in moving.target && moving.target.key === node.key && 'z-10'
                )}
                style={position}
              >
                <Button
                  size="sm"
                  variant={targeted ? 'secondary' : active ? 'outline-strong' : 'outline'}
                  aria-pressed={active}
                  aria-invalid={invalidNodes.has(node.index) || undefined}
                  aria-keyshortcuts={movementShortcut}
                  data-canvas-target={editing ? node.index : undefined}
                  className={cn(
                    'size-full justify-start text-left',
                    editing && 'touch-none select-none',
                    editing && !wire && 'cursor-grab active:cursor-grabbing',
                    wire && !canTarget && 'cursor-default'
                  )}
                  onFocus={editing && (() => gesture.focusTarget(node.index))}
                  onPointerDown={
                    editing && ((event) => gesture.beginMove(event, { key: node.key }, position))
                  }
                  onKeyDown={
                    editing && ((event) => moveWithKeyboard(event, { key: node.key }, position))
                  }
                  onClick={(event) => {
                    if (gesture.consumeDragClick(event.detail)) {
                      return
                    }
                    if (wire) {
                      gesture.activateTarget(node.index)
                      return
                    }
                    onSelect({ node: node.index })
                  }}
                >
                  <Icon />
                  <span className="min-w-0 leading-tight">
                    <span className="block truncate font-mono" title={node.id}>
                      {node.title || node.id || t('pipelines.canvas.missingId', 'Missing stage ID')}
                    </span>
                    <span className="block truncate text-xs font-normal text-muted-foreground">
                      {canvasStageLabel(node.kind, t, node.raw)}
                      {entry === node.index && ` · ${t('pipelines.workflow.entry', 'Entry')}`}
                    </span>
                  </span>
                </Button>
                {hasPorts && (
                  <>
                    <PipelineCanvasPort
                      side="input"
                      label={t('pipelines.canvas.routeInput', 'Transition input')}
                      aria-label={t('pipelines.canvas.inputPort', 'Input for {{id}}', {
                        id: node.id
                      })}
                      data-canvas-target={node.index}
                      disabled={!canTarget}
                      active={targeted}
                      onFocus={() => gesture.focusTarget(node.index)}
                      onClick={() => gesture.activateTarget(node.index)}
                    />
                    <PipelineCanvasPort
                      side="output"
                      label={t('pipelines.canvas.routeOutput', 'Transition output')}
                      aria-label={t('pipelines.canvas.outputPort', 'Output for {{id}}', {
                        id: node.id
                      })}
                      aria-pressed={wire?.source === node.key}
                      active={wire?.source === node.key}
                      onPointerDown={(event) => gesture.beginConnection(event, node.key)}
                      onClick={(event) => {
                        if (!gesture.consumeDragClick(event.detail)) {
                          gesture.activateOutput(node.key)
                        }
                      }}
                    />
                  </>
                )}
              </div>
            )
          })}
          {terminals.map(({ state, position }) =>
            editing && state === 'completed' ? (
              <Button
                key={state}
                className={cn(
                  'absolute touch-none select-none',
                  wire ? 'cursor-default' : 'cursor-grab active:cursor-grabbing',
                  moving && 'terminal' in moving.target && 'z-10'
                )}
                variant="outline"
                size="sm"
                style={position}
                aria-keyshortcuts={movementShortcut}
                onKeyDown={(event) => moveWithKeyboard(event, { terminal: state }, position)}
                onPointerDown={(event) => gesture.beginMove(event, { terminal: state }, position)}
              >
                {t('pipelines.canvas.completed', 'End · completed')}
              </Button>
            ) : (
              <div
                key={state}
                className={cn(
                  'absolute flex items-center justify-center rounded-md border bg-card px-2 text-xs text-card-foreground',
                  run?.state === state &&
                    (state === 'completed'
                      ? 'border-status-success-border bg-status-success-background text-status-success'
                      : 'border-destructive/30 bg-destructive/5 text-destructive')
                )}
                style={position}
              >
                {state === 'completed'
                  ? t('pipelines.canvas.completed', 'End · completed')
                  : t('pipelines.canvas.failed', 'End · failed')}
              </div>
            )
          )}
        </div>
      </div>
    </div>
  )
}

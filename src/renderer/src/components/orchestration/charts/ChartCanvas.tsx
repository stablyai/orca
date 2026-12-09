import './orchestration-charts.css'
import React, { useCallback, useMemo, useState } from 'react'
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type OnConnectStartParams,
  type OnEdgesChange,
  type OnNodeDrag,
  type OnNodesChange
} from '@xyflow/react'
import { canConnectChartSeats } from '../../../../../shared/orchestration/charts/chart-graph-validation'
import type {
  ChartEdgeLiveState,
  ChartRunSnapshot,
  ChartSeatLiveState
} from '../../../../../shared/orchestration/charts/chart-live-types'
import type {
  ChartPosition,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import { getShortcutPlatform } from '@/lib/keyboard/shortcut-platform'
import {
  parseDroppedChartRoleTemplate,
  partitionPositionChanges
} from './chart-canvas-interactions'
import { ChartConnectionEdge, type ChartConnectionFlowEdge } from './ChartConnectionEdge'
import { ChartSeatNode, type ChartSeatFlowNode } from './ChartSeatNode'
import type { ChartRoleTemplate } from './orchestration-chart-defaults'

const NODE_TYPES = { chartSeat: ChartSeatNode }
const EDGE_TYPES = { chartConnection: ChartConnectionEdge }
export const CHART_ROLE_DND_MIME = 'application/x-orca-chart-role'

function isEditableEventTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) {
    return false
  }
  return Boolean(
    target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]')
  )
}

type ChartCanvasProps = {
  blueprint: OrchestrationChartBlueprint
  selectedSeatId: string | null
  selectedEdgeId: string | null
  isLiveMode: boolean
  liveSnapshot?: ChartRunSnapshot | null
  onSelect: (seatId: string | null, edgeId: string | null) => void
  onConnectSeats: (sourceId: string, targetId: string) => boolean
  onMoveSeats: (positions: Record<string, ChartPosition>) => void
  onDropTemplate: (template: ChartRoleTemplate, position: ChartPosition) => void
  onRemoveSeat: (seatId: string) => void
  onRemoveEdge: (edgeId: string) => void
  onUndo: () => void
  onRedo: () => void
  onJumpSeat?: (live: ChartSeatLiveState) => void
  onRebindSeat?: (seatId: string) => void
  onPromoteSeat?: (seatId: string) => void
  onResolveGate?: (gateId: string, resolution: string) => void
}

function ChartCanvasInner({
  blueprint,
  selectedSeatId,
  selectedEdgeId,
  isLiveMode,
  liveSnapshot,
  onSelect,
  onConnectSeats,
  onMoveSeats,
  onDropTemplate,
  onRemoveSeat,
  onRemoveEdge,
  onUndo,
  onRedo,
  onJumpSeat,
  onRebindSeat,
  onPromoteSeat,
  onResolveGate
}: ChartCanvasProps): React.JSX.Element {
  const { screenToFlowPosition } = useReactFlow()
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null)
  const [dragPositions, setDragPositions] = useState<Map<string, ChartPosition>>(() => new Map())
  const [livePositionsByKey, setLivePositionsByKey] = useState<Map<string, ChartPosition>>(
    () => new Map()
  )
  const liveRunId = liveSnapshot?.runId ?? ''
  const seatPositionById = useMemo(() => {
    const map = new Map<string, ChartPosition>()
    for (const s of blueprint.seats) {
      map.set(s.id, s.position)
    }
    return map
  }, [blueprint.seats])

  const liveSeatById = useMemo(() => {
    const map = new Map<string, ChartSeatLiveState>()
    for (const s of liveSnapshot?.seats ?? []) {
      map.set(s.seatId, s)
    }
    return map
  }, [liveSnapshot])

  const liveEdgeById = useMemo(() => {
    const map = new Map<string, ChartEdgeLiveState>()
    for (const e of liveSnapshot?.edges ?? []) {
      map.set(e.edgeId, e)
    }
    return map
  }, [liveSnapshot])

  const nodes = useMemo<ChartSeatFlowNode[]>(
    () =>
      blueprint.seats.map((seat) => {
        const connectTargetState =
          connectSourceId && connectSourceId !== seat.id
            ? canConnectChartSeats(blueprint, connectSourceId, seat.id).valid
              ? 'valid'
              : 'invalid'
            : null
        const pos = isLiveMode
          ? (livePositionsByKey.get(`${liveRunId}:${seat.id}`) ?? seat.position)
          : (dragPositions.get(seat.id) ?? seat.position)
        return {
          id: seat.id,
          type: 'chartSeat',
          position: pos,
          selected: seat.id === selectedSeatId,
          data: {
            seat,
            shape: blueprint.shape,
            isLiveMode,
            connectTargetState,
            live: isLiveMode ? liveSeatById.get(seat.id) : undefined,
            onJump: onJumpSeat,
            onRebind: onRebindSeat,
            onPromote: onPromoteSeat,
            onResolveGate
          }
        }
      }),
    [
      blueprint,
      connectSourceId,
      dragPositions,
      isLiveMode,
      livePositionsByKey,
      liveRunId,
      liveSeatById,
      onJumpSeat,
      onPromoteSeat,
      onRebindSeat,
      onResolveGate,
      selectedSeatId
    ]
  )

  const edges = useMemo<ChartConnectionFlowEdge[]>(
    () =>
      blueprint.edges.map((edge) => ({
        id: edge.id,
        source: edge.source,
        target: edge.target,
        type: 'chartConnection',
        selected: edge.id === selectedEdgeId,
        data: {
          edge,
          shape: blueprint.shape,
          live: isLiveMode ? liveEdgeById.get(edge.id) : undefined
        }
      })),
    [blueprint.edges, blueprint.shape, isLiveMode, liveEdgeById, selectedEdgeId]
  )

  const handleNodesChange = useCallback<OnNodesChange<ChartSeatFlowNode>>(
    (changes) => {
      const posChanges = changes.getByType('position')
      if (posChanges.length > 0) {
        const { livePatch, dragPatch, committedIds, commitPositions } = partitionPositionChanges(
          posChanges,
          isLiveMode,
          liveRunId,
          seatPositionById
        )
        if (isLiveMode && livePatch.size > 0) {
          setLivePositionsByKey((prev) => {
            const next = new Map(prev)
            for (const [k, v] of livePatch) {
              next.set(k, v)
            }
            return next
          })
        } else if (!isLiveMode && (dragPatch.size > 0 || committedIds.length > 0)) {
          setDragPositions((prev) => {
            const next = new Map(prev)
            for (const id of committedIds) {
              next.delete(id)
            }
            for (const [k, v] of dragPatch) {
              next.set(k, v)
            }
            return next
          })
          if (Object.keys(commitPositions).length > 0) {
            onMoveSeats(commitPositions)
          }
        }
      }
      for (const sel of changes.getByType('select')) {
        if (sel.selected) {
          onSelect(sel.id, null)
        }
      }
    },
    [isLiveMode, liveRunId, onMoveSeats, onSelect, seatPositionById]
  )

  const handleEdgesChange = useCallback<OnEdgesChange<ChartConnectionFlowEdge>>(
    (changes) => {
      for (const sel of changes.getByType('select')) {
        if (sel.selected) {
          onSelect(null, sel.id)
        }
      }
      if (!isLiveMode) {
        for (const rem of changes.getByType('remove')) {
          onRemoveEdge(rem.id)
        }
      }
    },
    [isLiveMode, onRemoveEdge, onSelect]
  )

  const handleNodeDragStop = useCallback<OnNodeDrag<ChartSeatFlowNode>>(
    (_event, node) => {
      const nextPos = { x: Math.round(node.position.x), y: Math.round(node.position.y) }
      if (isLiveMode) {
        setLivePositionsByKey((prev) => {
          const next = new Map(prev)
          next.set(`${liveRunId}:${node.id}`, nextPos)
          return next
        })
        return
      }
      setDragPositions((prev) => {
        if (!prev.has(node.id)) {
          return prev
        }
        const next = new Map(prev)
        next.delete(node.id)
        return next
      })
      const current = seatPositionById.get(node.id)
      if (!current || current.x !== nextPos.x || current.y !== nextPos.y) {
        const move: Record<string, ChartPosition> = Object.create(null)
        move[node.id] = nextPos
        onMoveSeats(move)
      }
    },
    [isLiveMode, liveRunId, onMoveSeats, seatPositionById]
  )

  const handleConnectStart = useCallback(
    (_event: MouseEvent | TouchEvent, params: OnConnectStartParams) => {
      if (!isLiveMode && params.nodeId) {
        setConnectSourceId(params.nodeId)
      }
    },
    [isLiveMode]
  )

  const handleConnectEnd = useCallback(() => setConnectSourceId(null), [])

  const handleConnect = useCallback(
    (connection: Connection) => {
      setConnectSourceId(null)
      if (!isLiveMode && connection.source && connection.target) {
        onConnectSeats(connection.source, connection.target)
      }
    },
    [isLiveMode, onConnectSeats]
  )

  const handleDragOver = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (!isLiveMode && event.dataTransfer.types.includes(CHART_ROLE_DND_MIME)) {
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
      }
    },
    [isLiveMode]
  )

  const handleDrop = useCallback(
    (event: React.DragEvent<HTMLDivElement>) => {
      if (isLiveMode) {
        return
      }
      const raw = event.dataTransfer.getData(CHART_ROLE_DND_MIME)
      if (!raw) {
        return
      }
      const template = parseDroppedChartRoleTemplate(raw)
      if (!template) {
        return
      }
      event.preventDefault()
      const position = screenToFlowPosition({ x: event.clientX, y: event.clientY })
      onDropTemplate(template, { x: Math.round(position.x), y: Math.round(position.y) })
    },
    [isLiveMode, onDropTemplate, screenToFlowPosition]
  )

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      if (isLiveMode || isEditableEventTarget(event.target)) {
        return
      }
      const isMac = getShortcutPlatform() === 'darwin'
      const mod = isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey
      if (mod && event.key.toLowerCase() === 'z') {
        event.preventDefault()
        if (event.shiftKey) {
          onRedo()
        } else {
          onUndo()
        }
        return
      }
      if (!isMac && mod && event.key.toLowerCase() === 'y') {
        event.preventDefault()
        onRedo()
        return
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        if (selectedSeatId) {
          event.preventDefault()
          onRemoveSeat(selectedSeatId)
        } else if (selectedEdgeId) {
          event.preventDefault()
          onRemoveEdge(selectedEdgeId)
        }
      }
    },
    [isLiveMode, onRedo, onRemoveEdge, onRemoveSeat, onUndo, selectedEdgeId, selectedSeatId]
  )

  return (
    <div
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      className="orca-chart-flow relative h-full min-h-0 w-full flex-1 outline-none"
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onNodeDragStop={handleNodeDragStop}
        onConnectStart={handleConnectStart}
        onConnectEnd={handleConnectEnd}
        onConnect={handleConnect}
        onPaneClick={() => onSelect(null, null)}
        fitView
        fitViewOptions={{ padding: 0.34, maxZoom: 0.92 }}
        minZoom={0.35}
        nodesConnectable={!isLiveMode}
        deleteKeyCode={null}
      >
        <Background gap={20} size={1} />
        <Controls showInteractive={!isLiveMode} />
        <MiniMap pannable zoomable />
      </ReactFlow>
    </div>
  )
}

export function ChartCanvas(props: ChartCanvasProps): React.JSX.Element {
  return (
    <ReactFlowProvider>
      <ChartCanvasInner {...props} />
    </ReactFlowProvider>
  )
}

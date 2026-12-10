import './orchestration-charts.css'
import React, {
  memo,
  startTransition,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react'
import {
  Background,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
  type Connection,
  type EdgeMouseHandler,
  type NodeMouseHandler,
  type OnConnectStartParams,
  type OnNodeDrag
} from '@xyflow/react'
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
  buildCommittedSeatPositions,
  parseDroppedChartRoleTemplate,
  reconcileChartFlowEdges,
  reconcileChartFlowNodes
} from './chart-canvas-interactions'
import { ChartConnectionEdge, type ChartConnectionFlowEdge } from './ChartConnectionEdge'
import { ChartSeatNode, type ChartSeatFlowNode } from './ChartSeatNode'
import type { ChartRoleTemplate } from './orchestration-chart-defaults'

const NODE_TYPES = { chartSeat: ChartSeatNode }
const EDGE_TYPES = { chartConnection: ChartConnectionEdge }
const FIT_VIEW_OPTIONS = { padding: 0.34, maxZoom: 0.92 }
const EMPTY_POSITION_MAP: ReadonlyMap<string, ChartPosition> = new Map()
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
  const { screenToFlowPosition, setNodes, setEdges } = useReactFlow<
    ChartSeatFlowNode,
    ChartConnectionFlowEdge
  >()
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null)
  const livePositionsByKeyRef = useRef<Map<string, ChartPosition>>(new Map())
  const selectionRef = useRef({ seatId: selectedSeatId, edgeId: selectedEdgeId })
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

  const [initialNodes] = useState<ChartSeatFlowNode[]>(() =>
    reconcileChartFlowNodes([], {
      blueprint,
      selectedSeatId,
      isLiveMode,
      liveRunId,
      connectSourceId: null,
      liveSeatById,
      livePositionsByKey: EMPTY_POSITION_MAP,
      onJumpSeat,
      onRebindSeat,
      onPromoteSeat,
      onResolveGate
    })
  )

  const [initialEdges] = useState<ChartConnectionFlowEdge[]>(() =>
    reconcileChartFlowEdges([], {
      blueprint,
      selectedEdgeId,
      isLiveMode,
      liveEdgeById
    })
  )

  useEffect(() => {
    selectionRef.current = { seatId: selectedSeatId, edgeId: selectedEdgeId }
  }, [selectedEdgeId, selectedSeatId])

  useEffect(() => {
    setNodes((prev) =>
      reconcileChartFlowNodes(prev, {
        blueprint,
        selectedSeatId,
        isLiveMode,
        liveRunId,
        connectSourceId,
        liveSeatById,
        livePositionsByKey: livePositionsByKeyRef.current,
        onJumpSeat,
        onRebindSeat,
        onPromoteSeat,
        onResolveGate
      })
    )
  }, [
    blueprint,
    connectSourceId,
    isLiveMode,
    liveRunId,
    liveSeatById,
    onJumpSeat,
    onPromoteSeat,
    onRebindSeat,
    onResolveGate,
    selectedSeatId,
    setNodes
  ])

  useEffect(() => {
    setEdges((prev) =>
      reconcileChartFlowEdges(prev, {
        blueprint,
        selectedEdgeId,
        isLiveMode,
        liveEdgeById
      })
    )
  }, [blueprint, isLiveMode, liveEdgeById, selectedEdgeId, setEdges])

  const selectSeatTransition = useCallback(
    (seatId: string | null, edgeId: string | null) => {
      if (selectionRef.current.seatId === seatId && selectionRef.current.edgeId === edgeId) {
        return
      }
      selectionRef.current = { seatId, edgeId }
      startTransition(() => {
        onSelect(seatId, edgeId)
      })
    },
    [onSelect]
  )

  const handleNodeDragStart = useCallback<OnNodeDrag<ChartSeatFlowNode>>(
    (_event, node) => {
      selectSeatTransition(node.id, null)
    },
    [selectSeatTransition]
  )

  const handleNodeDragStop = useCallback<OnNodeDrag<ChartSeatFlowNode>>(
    (_event, node, draggedNodes) => {
      const targets = draggedNodes.length > 0 ? draggedNodes : [node]
      if (isLiveMode) {
        for (const target of targets) {
          livePositionsByKeyRef.current.set(`${liveRunId}:${target.id}`, {
            x: Math.round(target.position.x),
            y: Math.round(target.position.y)
          })
        }
        return
      }
      const move = buildCommittedSeatPositions(targets, seatPositionById)
      if (Object.keys(move).length > 0) {
        onMoveSeats(move)
      }
    },
    [isLiveMode, liveRunId, onMoveSeats, seatPositionById]
  )

  const handleNodeClick = useCallback<NodeMouseHandler<ChartSeatFlowNode>>(
    (_event, node) => {
      selectSeatTransition(node.id, null)
    },
    [selectSeatTransition]
  )

  const handleEdgeClick = useCallback<EdgeMouseHandler<ChartConnectionFlowEdge>>(
    (_event, edge) => {
      selectSeatTransition(null, edge.id)
    },
    [selectSeatTransition]
  )

  const handlePaneClick = useCallback(() => {
    selectSeatTransition(null, null)
  }, [selectSeatTransition])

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
        defaultNodes={initialNodes}
        defaultEdges={initialEdges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        onNodeDragStart={handleNodeDragStart}
        onNodeDragStop={handleNodeDragStop}
        onNodeClick={handleNodeClick}
        onEdgeClick={handleEdgeClick}
        onPaneClick={handlePaneClick}
        onConnectStart={handleConnectStart}
        onConnectEnd={handleConnectEnd}
        onConnect={handleConnect}
        fitView
        fitViewOptions={FIT_VIEW_OPTIONS}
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

export const ChartCanvas = memo(function ChartCanvas(props: ChartCanvasProps): React.JSX.Element {
  return (
    <ReactFlowProvider>
      <ChartCanvasInner {...props} />
    </ReactFlowProvider>
  )
})

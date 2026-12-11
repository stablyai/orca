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
  type OnNodeDrag,
  type OnNodesChange,
  type OnSelectionChangeParams
} from '@xyflow/react'
import type {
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
  deriveSingleCanvasSelection,
  extractSettledSeatMoves,
  indexByKey,
  isCanvasEditableTarget,
  parseDroppedChartRoleTemplate,
  reconcileChartFlowEdges,
  reconcileChartFlowNodes,
  resolveChartCanvasKeyAction
} from './chart-canvas-interactions'
import { ChartConnectionEdge, type ChartConnectionFlowEdge } from './ChartConnectionEdge'
import { ChartSeatNode, type ChartSeatFlowNode } from './ChartSeatNode'
import type { ChartRoleTemplate } from './orchestration-chart-defaults'

const NODE_TYPES = { chartSeat: ChartSeatNode }
const EDGE_TYPES = { chartConnection: ChartConnectionEdge }
const FIT_VIEW_OPTIONS = { padding: 0.34, maxZoom: 0.92 }
const EMPTY_POSITION_MAP: ReadonlyMap<string, ChartPosition> = new Map()
export const CHART_ROLE_DND_MIME = 'application/x-orca-chart-role'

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

  const seatPositionById = useMemo(
    () =>
      indexByKey(
        blueprint.seats,
        (s) => s.id,
        (s) => s.position
      ),
    [blueprint.seats]
  )
  const liveSeatById = useMemo(
    () => indexByKey(liveSnapshot?.seats ?? [], (s) => s.seatId),
    [liveSnapshot]
  )
  const liveEdgeById = useMemo(
    () => indexByKey(liveSnapshot?.edges ?? [], (e) => e.edgeId),
    [liveSnapshot]
  )

  const nodeBaseInput = useMemo(
    () => ({
      blueprint,
      selectedSeatId,
      isLiveMode,
      liveRunId,
      connectSourceId,
      liveSeatById,
      onJumpSeat,
      onRebindSeat,
      onPromoteSeat,
      onResolveGate
    }),
    [
      blueprint,
      connectSourceId,
      isLiveMode,
      liveRunId,
      liveSeatById,
      onJumpSeat,
      onPromoteSeat,
      onRebindSeat,
      onResolveGate,
      selectedSeatId
    ]
  )
  const edgeInput = useMemo(
    () => ({ blueprint, selectedEdgeId, isLiveMode, liveEdgeById }),
    [blueprint, isLiveMode, liveEdgeById, selectedEdgeId]
  )
  const [initialNodes] = useState<ChartSeatFlowNode[]>(() =>
    reconcileChartFlowNodes([], {
      ...nodeBaseInput,
      connectSourceId: null,
      livePositionsByKey: EMPTY_POSITION_MAP
    })
  )
  const [initialEdges] = useState<ChartConnectionFlowEdge[]>(() =>
    reconcileChartFlowEdges([], edgeInput)
  )

  useEffect(() => {
    selectionRef.current = { seatId: selectedSeatId, edgeId: selectedEdgeId }
  }, [selectedEdgeId, selectedSeatId])

  useEffect(() => {
    setNodes((prev) =>
      reconcileChartFlowNodes(prev, {
        ...nodeBaseInput,
        livePositionsByKey: livePositionsByKeyRef.current
      })
    )
  }, [nodeBaseInput, setNodes])

  useEffect(() => {
    setEdges((prev) => reconcileChartFlowEdges(prev, edgeInput))
  }, [edgeInput, setEdges])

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

  const commitSeatPositions = useCallback(
    (targets: readonly { id: string; position: ChartPosition }[]) => {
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

  const handleNodeDragStart = useCallback<OnNodeDrag<ChartSeatFlowNode>>(
    (_event, node) => {
      selectSeatTransition(node.id, null)
    },
    [selectSeatTransition]
  )

  const handleNodesChange = useCallback<OnNodesChange<ChartSeatFlowNode>>(
    (changes) => {
      const settledMoves = extractSettledSeatMoves(changes)
      if (settledMoves.length > 0) {
        commitSeatPositions(settledMoves)
      }
    },
    [commitSeatPositions]
  )

  const handleSelectionChange = useCallback(
    ({ nodes, edges }: OnSelectionChangeParams<ChartSeatFlowNode, ChartConnectionFlowEdge>) => {
      const next = deriveSingleCanvasSelection(nodes, edges, selectionRef.current)
      selectSeatTransition(next.seatId, next.edgeId)
    },
    [selectSeatTransition]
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
      if (isLiveMode || isCanvasEditableTarget(event.target)) {
        return
      }
      const action = resolveChartCanvasKeyAction({
        key: event.key,
        metaKey: event.metaKey,
        ctrlKey: event.ctrlKey,
        shiftKey: event.shiftKey,
        isMac: getShortcutPlatform() === 'darwin'
      })
      if (!action) {
        return
      }
      if (action === 'undo' || action === 'redo') {
        event.preventDefault()
        if (action === 'redo') {
          onRedo()
        } else {
          onUndo()
        }
        return
      }
      const { seatId: currentSeatId, edgeId: currentEdgeId } = selectionRef.current
      if (currentSeatId || currentEdgeId) {
        event.preventDefault()
        if (currentSeatId) {
          onRemoveSeat(currentSeatId)
        } else if (currentEdgeId) {
          onRemoveEdge(currentEdgeId)
        }
      }
    },
    [isLiveMode, onRedo, onRemoveEdge, onRemoveSeat, onUndo]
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
        onNodesChange={handleNodesChange}
        onSelectionChange={handleSelectionChange}
        onNodeDragStart={handleNodeDragStart}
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

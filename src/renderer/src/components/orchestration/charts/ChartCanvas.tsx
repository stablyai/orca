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
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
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
  const [dragPositions, setDragPositions] = useState<Record<string, ChartPosition>>({})
  const [livePositionsByKey, setLivePositionsByKey] = useState<Record<string, ChartPosition>>({})
  const liveRunId = liveSnapshot?.runId ?? ''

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
          ? (livePositionsByKey[`${liveRunId}:${seat.id}`] ?? seat.position)
          : (dragPositions[seat.id] ?? seat.position)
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
        const patch: Record<string, ChartPosition> = {}
        for (const ch of posChanges) {
          if (ch.position) {
            patch[isLiveMode ? `${liveRunId}:${ch.id}` : ch.id] = {
              x: Math.round(ch.position.x),
              y: Math.round(ch.position.y)
            }
          }
        }
        if (Object.keys(patch).length > 0) {
          if (isLiveMode) {
            setLivePositionsByKey((prev) => ({ ...prev, ...patch }))
          } else {
            setDragPositions((prev) => ({ ...prev, ...patch }))
          }
        }
      }
      for (const sel of changes.getByType('select')) {
        if (sel.selected) {
          onSelect(sel.id, null)
        }
      }
    },
    [isLiveMode, liveRunId, onSelect]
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
        setLivePositionsByKey((prev) => ({ ...prev, [`${liveRunId}:${node.id}`]: nextPos }))
        return
      }
      setDragPositions((prev) => {
        if (!(node.id in prev)) {
          return prev
        }
        const next = { ...prev }
        delete next[node.id]
        return next
      })
      onMoveSeats({ [node.id]: nextPos })
    },
    [isLiveMode, liveRunId, onMoveSeats]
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
      event.preventDefault()
      try {
        const parsed: unknown = JSON.parse(raw)
        if (
          !parsed ||
          typeof parsed !== 'object' ||
          !('id' in parsed) ||
          !('role' in parsed) ||
          !('agentId' in parsed) ||
          typeof parsed.id !== 'string' ||
          typeof parsed.role !== 'string' ||
          typeof parsed.agentId !== 'string' ||
          (parsed.agentId !== 'auto' && !isTuiAgent(parsed.agentId))
        ) {
          return
        }
        const rawMode = 'workspaceMode' in parsed ? parsed.workspaceMode : undefined
        const workspaceMode =
          rawMode === 'current' ||
          rawMode === 'existing' ||
          rawMode === 'new-child' ||
          rawMode === 'new-top-level'
            ? rawMode
            : 'current'
        const template: ChartRoleTemplate = {
          id: parsed.id,
          role: parsed.role,
          agentId: parsed.agentId,
          brief: 'brief' in parsed && typeof parsed.brief === 'string' ? parsed.brief : '',
          workspaceMode,
          shapes: ['hierarchy', 'pipeline']
        }
        const position = screenToFlowPosition({ x: event.clientX, y: event.clientY })
        onDropTemplate(template, { x: Math.round(position.x), y: Math.round(position.y) })
      } catch {
        // Ignore malformed external drops.
      }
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

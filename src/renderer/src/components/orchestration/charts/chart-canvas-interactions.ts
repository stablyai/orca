import type { NodeChange } from '@xyflow/react'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import { canConnectChartSeats } from '../../../../../shared/orchestration/charts/chart-graph-validation'
import type {
  ChartEdgeLiveState,
  ChartSeatLiveState
} from '../../../../../shared/orchestration/charts/chart-live-types'
import type {
  ChartPosition,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import type { ChartConnectionEdgeData, ChartConnectionFlowEdge } from './ChartConnectionEdge'
import type { ChartSeatFlowNode, ChartSeatNodeData } from './ChartSeatNode'
import type { ChartRoleTemplate } from './orchestration-chart-defaults'

export type ReconcileChartFlowNodesInput = {
  blueprint: OrchestrationChartBlueprint
  selectedSeatId: string | null
  isLiveMode: boolean
  liveRunId: string
  connectSourceId: string | null
  liveSeatById: ReadonlyMap<string, ChartSeatLiveState>
  livePositionsByKey: ReadonlyMap<string, ChartPosition>
  onJumpSeat?: (live: ChartSeatLiveState) => void
  onRebindSeat?: (seatId: string) => void
  onPromoteSeat?: (seatId: string) => void
  onResolveGate?: (gateId: string, resolution: string) => void
}

export type ReconcileChartFlowEdgesInput = {
  blueprint: OrchestrationChartBlueprint
  selectedEdgeId: string | null
  isLiveMode: boolean
  liveEdgeById: ReadonlyMap<string, ChartEdgeLiveState>
}

export function parseDroppedChartRoleTemplate(raw: string): ChartRoleTemplate | null {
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
      return null
    }
    const rawMode = 'workspaceMode' in parsed ? parsed.workspaceMode : undefined
    const workspaceMode =
      rawMode === 'current' ||
      rawMode === 'existing' ||
      rawMode === 'new-child' ||
      rawMode === 'new-top-level'
        ? rawMode
        : 'current'
    return {
      id: parsed.id,
      role: parsed.role,
      agentId: parsed.agentId,
      brief: 'brief' in parsed && typeof parsed.brief === 'string' ? parsed.brief : '',
      workspaceMode,
      shapes: ['hierarchy', 'pipeline']
    }
  } catch {
    return null
  }
}

export function reconcileChartFlowNodes(
  prevNodes: ChartSeatFlowNode[],
  input: ReconcileChartFlowNodesInput
): ChartSeatFlowNode[] {
  const prevById = indexByKey(prevNodes, (node) => node.id)

  let changed = prevNodes.length !== input.blueprint.seats.length
  const nextNodes = input.blueprint.seats.map((seat, idx): ChartSeatFlowNode => {
    const prevNode = prevById.get(seat.id)
    if (!changed && prevNodes[idx]?.id !== seat.id) {
      changed = true
    }

    const connectTargetState: ChartSeatNodeData['connectTargetState'] =
      input.connectSourceId && input.connectSourceId !== seat.id
        ? canConnectChartSeats(input.blueprint, input.connectSourceId, seat.id).valid
          ? 'valid'
          : 'invalid'
        : null
    const targetPosition = input.isLiveMode
      ? (input.livePositionsByKey.get(`${input.liveRunId}:${seat.id}`) ?? seat.position)
      : seat.position
    const live = input.isLiveMode ? input.liveSeatById.get(seat.id) : undefined
    const selected = seat.id === input.selectedSeatId
    const sameShape = prevNode !== undefined && prevNode.data.shape === input.blueprint.shape

    const position =
      sameShape && prevNode.dragging
        ? prevNode.position
        : prevNode &&
            prevNode.position.x === targetPosition.x &&
            prevNode.position.y === targetPosition.y
          ? prevNode.position
          : targetPosition

    const prevData = prevNode?.data
    const data: ChartSeatNodeData =
      prevData &&
      prevData.seat === seat &&
      prevData.shape === input.blueprint.shape &&
      prevData.isLiveMode === input.isLiveMode &&
      prevData.connectTargetState === connectTargetState &&
      prevData.live === live &&
      prevData.onJump === input.onJumpSeat &&
      prevData.onRebind === input.onRebindSeat &&
      prevData.onPromote === input.onPromoteSeat &&
      prevData.onResolveGate === input.onResolveGate
        ? prevData
        : {
            seat,
            shape: input.blueprint.shape,
            isLiveMode: input.isLiveMode,
            connectTargetState,
            live,
            onJump: input.onJumpSeat,
            onRebind: input.onRebindSeat,
            onPromote: input.onPromoteSeat,
            onResolveGate: input.onResolveGate
          }

    if (
      sameShape &&
      prevNode.type === 'chartSeat' &&
      prevNode.position === position &&
      Boolean(prevNode.selected) === selected &&
      prevNode.data === data
    ) {
      return prevNode
    }

    changed = true
    return sameShape
      ? {
          ...prevNode,
          position,
          selected,
          data
        }
      : {
          id: seat.id,
          type: 'chartSeat',
          position,
          selected,
          data
        }
  })

  return changed ? nextNodes : prevNodes
}

export function reconcileChartFlowEdges(
  prevEdges: ChartConnectionFlowEdge[],
  input: ReconcileChartFlowEdgesInput
): ChartConnectionFlowEdge[] {
  const prevById = indexByKey(prevEdges, (edge) => edge.id)

  let changed = prevEdges.length !== input.blueprint.edges.length
  const nextEdges = input.blueprint.edges.map((edge, idx): ChartConnectionFlowEdge => {
    const prevEdge = prevById.get(edge.id)
    if (!changed && prevEdges[idx]?.id !== edge.id) {
      changed = true
    }

    const selected = edge.id === input.selectedEdgeId
    const live = input.isLiveMode ? input.liveEdgeById.get(edge.id) : undefined
    const prevData = prevEdge?.data
    const data: ChartConnectionEdgeData =
      prevData &&
      prevData.edge === edge &&
      prevData.shape === input.blueprint.shape &&
      prevData.live === live
        ? prevData
        : {
            edge,
            shape: input.blueprint.shape,
            live
          }

    if (
      prevEdge &&
      prevEdge.source === edge.source &&
      prevEdge.target === edge.target &&
      prevEdge.type === 'chartConnection' &&
      Boolean(prevEdge.selected) === selected &&
      prevEdge.data === data
    ) {
      return prevEdge
    }

    changed = true
    return prevEdge
      ? {
          ...prevEdge,
          source: edge.source,
          target: edge.target,
          type: 'chartConnection',
          selected,
          data
        }
      : {
          id: edge.id,
          source: edge.source,
          target: edge.target,
          type: 'chartConnection',
          selected,
          data
        }
  })

  return changed ? nextEdges : prevEdges
}

export function buildCommittedSeatPositions(
  draggedNodes: readonly { id: string; position: ChartPosition }[],
  seatPositionById: ReadonlyMap<string, ChartPosition>
): Record<string, ChartPosition> {
  const commit: Record<string, ChartPosition> = Object.create(null)
  for (const node of draggedNodes) {
    const rounded = { x: Math.round(node.position.x), y: Math.round(node.position.y) }
    const current = seatPositionById.get(node.id)
    if (!current || current.x !== rounded.x || current.y !== rounded.y) {
      commit[node.id] = rounded
    }
  }
  return commit
}

export function extractSettledSeatMoves(
  changes: Iterable<NodeChange>
): { id: string; position: ChartPosition }[] {
  const moves: { id: string; position: ChartPosition }[] = []
  for (const change of changes) {
    if (change.type === 'position' && change.dragging === false && change.position) {
      moves.push({ id: change.id, position: change.position })
    }
  }
  return moves
}

export function isCanvasEditableTarget(target: EventTarget | null): boolean {
  return (
    target instanceof HTMLElement &&
    Boolean(target.closest('input, textarea, select, [contenteditable="true"], [role="textbox"]'))
  )
}

export function indexByKey<T>(items: readonly T[], getKey: (item: T) => string): Map<string, T>
export function indexByKey<T, V>(
  items: readonly T[],
  getKey: (item: T) => string,
  getValue: (item: T) => V
): Map<string, V>
export function indexByKey<T, V>(
  items: readonly T[],
  getKey: (item: T) => string,
  getValue?: (item: T) => V
): Map<string, T | V> {
  const map = new Map<string, T | V>()
  for (const item of items) {
    map.set(getKey(item), getValue ? getValue(item) : item)
  }
  return map
}

export function resolveChartCanvasKeyAction(args: {
  key: string
  metaKey: boolean
  ctrlKey: boolean
  shiftKey: boolean
  isMac: boolean
}): 'undo' | 'redo' | 'delete' | null {
  const mod = args.isMac ? args.metaKey && !args.ctrlKey : args.ctrlKey && !args.metaKey
  const lower = args.key.toLowerCase()
  if (mod && lower === 'z') {
    return args.shiftKey ? 'redo' : 'undo'
  }
  if (!args.isMac && mod && lower === 'y') {
    return 'redo'
  }
  if (args.key === 'Delete' || args.key === 'Backspace') {
    return 'delete'
  }
  return null
}

export function deriveSingleCanvasSelection(
  selectedNodes: readonly { id: string }[],
  selectedEdges: readonly { id: string }[],
  current: { seatId: string | null; edgeId: string | null }
): { seatId: string | null; edgeId: string | null } {
  if (selectedNodes.length > 0) {
    const chosen = selectedNodes.find((n) => n.id !== current.seatId) ?? selectedNodes[0]!
    return { seatId: chosen.id, edgeId: null }
  }
  if (selectedEdges.length > 0) {
    const chosen = selectedEdges.find((e) => e.id !== current.edgeId) ?? selectedEdges[0]!
    return { seatId: null, edgeId: chosen.id }
  }
  return { seatId: null, edgeId: null }
}

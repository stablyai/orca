import dagre from '@dagrejs/dagre'
import { stratify, tree } from 'd3-hierarchy'
import type {
  ChartPosition,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'

const NODE_WIDTH = 224
const NODE_HEIGHT = 112
const HIERARCHY_DX = 256
const HIERARCHY_DY = 168

type HierarchyDatum = {
  id: string
  parentId: string | null
}

function layoutHierarchyPositions(
  blueprint: OrchestrationChartBlueprint
): Map<string, ChartPosition> {
  const positions = new Map<string, ChartPosition>()
  if (blueprint.seats.length === 0) {
    return positions
  }
  const seatIds = new Set(blueprint.seats.map((s) => s.id))
  const parentByChild = new Map<string, string>()
  for (const edge of blueprint.edges) {
    if (
      edge.kind === 'manages' &&
      seatIds.has(edge.source) &&
      seatIds.has(edge.target) &&
      !parentByChild.has(edge.target)
    ) {
      parentByChild.set(edge.target, edge.source)
    }
  }

  const syntheticRootId = '__orca_chart_root__'
  const rows: HierarchyDatum[] = [
    { id: syntheticRootId, parentId: null },
    ...blueprint.seats.map((seat) => ({
      id: seat.id,
      parentId: parentByChild.get(seat.id) ?? syntheticRootId
    }))
  ]

  try {
    const root = stratify<HierarchyDatum>()
      .id((d) => d.id)
      .parentId((d) => d.parentId)(rows)
    const computed = tree<HierarchyDatum>().nodeSize([HIERARCHY_DX, HIERARCHY_DY])(root)
    let minX = Infinity
    for (const node of computed.descendants()) {
      if (node.id !== syntheticRootId && node.x < minX) {
        minX = node.x
      }
    }
    const shiftX = Number.isFinite(minX) ? 80 - minX : 80
    for (const node of computed.descendants()) {
      if (!node.id || node.id === syntheticRootId) {
        continue
      }
      positions.set(node.id, {
        x: Math.round(node.x + shiftX),
        y: Math.round(Math.max(40, (node.depth - 1) * HIERARCHY_DY + 40))
      })
    }
    return positions
  } catch {
    return layoutPipelinePositions(blueprint)
  }
}

function layoutPipelinePositions(
  blueprint: OrchestrationChartBlueprint
): Map<string, ChartPosition> {
  const positions = new Map<string, ChartPosition>()
  if (blueprint.seats.length === 0) {
    return positions
  }
  const graph = new dagre.graphlib.Graph()
  graph.setDefaultEdgeLabel(() => ({}))
  graph.setGraph({ rankdir: 'LR', nodesep: 52, ranksep: 88, marginx: 40, marginy: 40 })
  for (const seat of blueprint.seats) {
    graph.setNode(seat.id, { width: NODE_WIDTH, height: NODE_HEIGHT })
  }
  const seatIds = new Set(blueprint.seats.map((s) => s.id))
  for (const edge of blueprint.edges) {
    if (seatIds.has(edge.source) && seatIds.has(edge.target)) {
      graph.setEdge(edge.source, edge.target)
    }
  }
  dagre.layout(graph)
  for (const seat of blueprint.seats) {
    const node = graph.node(seat.id)
    if (node) {
      positions.set(seat.id, {
        x: Math.round(node.x - NODE_WIDTH / 2),
        y: Math.round(node.y - NODE_HEIGHT / 2)
      })
    }
  }
  return positions
}

export function autoLayoutChartBlueprint(
  blueprint: OrchestrationChartBlueprint
): OrchestrationChartBlueprint {
  const positions =
    blueprint.shape === 'hierarchy'
      ? layoutHierarchyPositions(blueprint)
      : layoutPipelinePositions(blueprint)
  return {
    ...blueprint,
    seats: blueprint.seats.map((seat) => ({
      ...seat,
      position: positions.get(seat.id) ?? seat.position
    }))
  }
}

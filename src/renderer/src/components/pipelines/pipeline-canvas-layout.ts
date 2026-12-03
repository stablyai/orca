import type { CanvasArc, CanvasNode } from './workflow-canvas-graph'
import {
  canvasBoxesOverlap,
  routeCanvasWire,
  type CanvasBox,
  type CanvasPoint
} from './pipeline-canvas-routing'

const width = 168
const nodeHeight = 54
const gap = 48
const rowGap = 36
const padding = 16
const portGap = 9
const laneGap = 12
export const canvasPositionLimit = 32_768
export const canvasPadding = padding

type Terminal = 'completed' | 'failed'
export type CanvasMoveTarget = { key: string } | { terminal: 'completed' }
export type CanvasMove = { target: CanvasMoveTarget; point: CanvasPoint }
type Vertex = {
  column: number
  x: number
  y: number
  height: number
  incoming: Wire[]
  outgoing: Wire[]
}
type Wire = {
  arc: CanvasArc
  from: Vertex
  to: Vertex
  start: number
  end: number
}

function vertex(column: number): Vertex {
  return { column, x: 0, y: 0, height: nodeHeight, incoming: [], outgoing: [] }
}

function portY(box: Vertex, count: number, index: number) {
  return box.y + box.height / 2 + (index - (count - 1) / 2) * portGap
}

function boxStyle({ x, y, height }: Vertex) {
  return { left: x, top: y, width, height }
}

export function layoutCanvasDiagram(
  nodes: readonly CanvasNode[],
  pinned?: ReadonlyMap<string, CanvasPoint>,
  completed?: CanvasPoint,
  moving?: CanvasMove
) {
  const lastDepth = Math.max(0, ...nodes.map(({ depth }) => depth ?? 0))
  const vertices = nodes.map(({ depth }) => vertex(depth ?? 0))
  const terminals = new Map<Terminal, Vertex>()
  const arcs = nodes.flatMap(({ arcs }) => arcs)
  for (const state of ['completed', 'failed'] as const) {
    if (arcs.some(({ target }) => target === state)) {
      terminals.set(state, vertex(lastDepth + 1))
    }
  }

  const wires: Wire[] = []
  const outer: Wire[] = []
  const lanes = new Map<number, number>()
  for (const arc of arcs) {
    const from = vertices[arc.node]
    const to =
      typeof arc.target === 'number'
        ? vertices[arc.target]
        : arc.target && terminals.get(arc.target)
    if (!to) {
      continue
    }
    const wire = { arc, from, to, start: 0, end: 0 }
    from.outgoing.push(wire)
    to.incoming.push(wire)
    wires.push(wire)
    if (to.column !== from.column + 1) {
      outer.push(wire)
      for (const column of [from.column + 1, to.column]) {
        lanes.set(column, (lanes.get(column) ?? 0) + 1)
      }
    }
  }

  const columns = Array.from(
    { length: lastDepth + 1 + Number(terminals.size > 0) },
    () => new Array<Vertex>()
  )
  for (const box of [...vertices, ...terminals.values()]) {
    columns[box.column].push(box)
  }
  const gapWidth = (column: number) => Math.max(gap, ((lanes.get(column) ?? 0) + 2) * laneGap)
  let right = lanes.has(0) ? gapWidth(0) : padding
  let bottom = padding + nodeHeight
  for (const [column, boxes] of columns.entries()) {
    let y = padding
    for (const box of boxes) {
      box.x = right
      box.y = y
      box.height = Math.max(
        nodeHeight,
        (Math.max(box.incoming.length, box.outgoing.length) - 1) * portGap + 24
      )
      bottom = Math.max(bottom, y + box.height)
      y += box.height + rowGap
    }
    right += width
    if (column < columns.length - 1) {
      right += gapWidth(column + 1)
    }
  }

  const boxes = [...vertices, ...terminals.values()]
  const end = terminals.get('completed')
  const manual = moving || (end && completed) || nodes.some(({ key }) => pinned?.has(key))
  if (manual) {
    const locked = new Set<Vertex>()
    for (const node of nodes) {
      const point = pinned?.get(node.key)
      if (point) {
        Object.assign(vertices[node.index], point)
        locked.add(vertices[node.index])
      }
    }
    if (end && completed) {
      Object.assign(end, completed)
      locked.add(end)
    }
    const placed: CanvasBox[] = []
    const ordered = [...locked, ...boxes.filter((box) => !locked.has(box))]
    for (const box of ordered) {
      const footprint = { ...box, width }
      for (const obstacle of placed) {
        if (canvasBoxesOverlap(footprint, obstacle)) {
          footprint.y = obstacle.y + obstacle.height + rowGap
        }
      }
      box.y = footprint.y
      placed.push(footprint)
      placed.sort((a, b) => a.y - b.y)
    }
    if (moving) {
      const target = moving.target
      const dragging =
        'terminal' in target ? end : vertices[nodes.findIndex(({ key }) => key === target.key)]
      if (dragging) {
        Object.assign(dragging, moving.point)
      }
    }
    right = Math.max(right, ...boxes.map(({ x }) => x + width + gap))
    bottom = Math.max(bottom, ...boxes.map(({ y, height }) => y + height))
  }

  for (const box of boxes) {
    box.outgoing.sort((a, b) => a.to.y - b.to.y || a.to.x - b.to.x)
    box.incoming.sort((a, b) => a.from.y - b.from.y || a.from.x - b.from.x)
    box.outgoing.forEach((wire, index) => {
      wire.start = portY(box, box.outgoing.length, index)
    })
    box.incoming.forEach((wire, index) => {
      wire.end = portY(box, box.incoming.length, index)
    })
  }

  const usedLanes = new Map<number, number>()
  const outerIndex = new Map(outer.map((wire, index) => [wire, index]))
  const obstacles = manual ? boxes.map(({ x, y, height }) => ({ x, y, height, width })) : undefined
  let routedBottom = bottom
  const reserveLane = (column: number, left: number) => {
    const next = (usedLanes.get(column) ?? 0) + 1
    usedLanes.set(column, next)
    return left + next * laneGap
  }
  const routes = wires.map((wire, index) => {
    const { arc, from, to, start, end } = wire
    if (obstacles) {
      const route = routeCanvasWire(
        { ...from, width },
        { ...to, width },
        start,
        end,
        obstacles,
        bottom + (index + 1) * laneGap
      )
      routedBottom = Math.max(routedBottom, route.bottom)
      return { arc, path: route.path }
    }
    const x = from.x + width
    const outerRoute = outerIndex.get(wire)
    if (outerRoute === undefined) {
      const bend = (to.x - x) * 0.55
      return {
        arc,
        path: `M ${x} ${start} C ${x + bend} ${start}, ${to.x - bend} ${end}, ${to.x} ${end}`
      }
    }

    // Each outer route owns two vertical lanes and one horizontal lane below the nodes.
    const exit = reserveLane(from.column + 1, x)
    const enter = reserveLane(to.column, to.x - gapWidth(to.column))
    const channel = bottom + (outerRoute + 1) * laneGap
    return {
      arc,
      path: `M ${x} ${start} Q ${exit} ${start}, ${exit} ${start + 8} V ${channel} H ${enter} V ${end + 8} Q ${enter} ${end}, ${to.x} ${end}`
    }
  })
  return {
    positions: vertices.map(boxStyle),
    terminals: [...terminals].map(([state, box]) => ({ state, position: boxStyle(box) })),
    routes,
    planeWidth: right + (lanes.has(columns.length) ? gapWidth(columns.length) : padding),
    planeHeight: routedBottom + (manual ? 0 : outer.length * laneGap) + padding
  }
}

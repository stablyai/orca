import { describe, expect, it } from 'vitest'
import type {
  ChartPosition,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import {
  buildCommittedSeatPositions,
  deriveSingleCanvasSelection,
  extractSettledSeatMoves,
  reconcileChartFlowEdges,
  reconcileChartFlowNodes
} from './chart-canvas-interactions'
import type { ChartSeatFlowNode } from './ChartSeatNode'
import { createDefaultChartBlueprint } from './orchestration-chart-defaults'

const EMPTY_POSITIONS: ReadonlyMap<string, ChartPosition> = new Map()

function makeHierarchyBlueprint(): OrchestrationChartBlueprint {
  return createDefaultChartBlueprint('hierarchy', 'Test Hierarchy')
}

describe('orchestration chart canvas reconciliation invariants', () => {
  it('preserves array, node, data identity, and measured/dragging metadata across reconciles', () => {
    const blueprint = makeHierarchyBlueprint()
    const input = {
      blueprint,
      selectedSeatId: 'director',
      isLiveMode: false,
      liveRunId: '',
      connectSourceId: null,
      liveSeatById: new Map(),
      livePositionsByKey: EMPTY_POSITIONS
    }

    const initial = reconcileChartFlowNodes([], input)
    expect(initial).toHaveLength(blueprint.seats.length)

    // Simulate React Flow measuring every node and dragging one node to an active pointer coordinate.
    const draggedPosition = { x: 412.6, y: 287.3 }
    const measuredAndDragging: ChartSeatFlowNode[] = initial.map((node) =>
      node.id === 'implementer'
        ? {
            ...node,
            measured: { width: 224, height: 118 },
            width: 224,
            height: 118,
            dragging: true,
            position: draggedPosition
          }
        : {
            ...node,
            measured: { width: 224, height: 118 },
            width: 224,
            height: 118
          }
    )

    // Reconciling with identical inputs preserves the exact array and node references.
    const unchanged = reconcileChartFlowNodes(measuredAndDragging, input)
    expect(unchanged).toBe(measuredAndDragging)

    // Updating an unrelated seat leaves untouched sibling nodes and the actively dragged node intact.
    const nextSeatZero = { ...blueprint.seats[0]!, role: 'Chief Architect' }
    const updatedBlueprint: OrchestrationChartBlueprint = {
      ...blueprint,
      seats: [nextSeatZero, ...blueprint.seats.slice(1)]
    }
    const partial = reconcileChartFlowNodes(measuredAndDragging, {
      ...input,
      blueprint: updatedBlueprint
    })

    expect(partial).not.toBe(measuredAndDragging)
    expect(partial[0]?.data.seat.role).toBe('Chief Architect')
    expect(partial[0]?.measured).toEqual({ width: 224, height: 118 })
    expect(partial[1]?.position).toBe(draggedPosition)
    expect(partial[1]?.dragging).toBe(true)
    expect(partial[1]).toBe(measuredAndDragging[1])
    expect(partial[2]).toBe(measuredAndDragging[2])
  })

  it('drops stale measured dimensions when switching chart shape on a reused seat ID', () => {
    const hierarchy = makeHierarchyBlueprint()
    const initial = reconcileChartFlowNodes([], {
      blueprint: hierarchy,
      selectedSeatId: null,
      isLiveMode: false,
      liveRunId: '',
      connectSourceId: null,
      liveSeatById: new Map(),
      livePositionsByKey: EMPTY_POSITIONS
    })
    const withMeasured: ChartSeatFlowNode[] = initial.map((node) => ({
      ...node,
      measured: { width: 224, height: 118 },
      width: 224,
      height: 118
    }))

    const pipeline: OrchestrationChartBlueprint = {
      ...hierarchy,
      shape: 'pipeline',
      edges: []
    }
    const switched = reconcileChartFlowNodes(withMeasured, {
      blueprint: pipeline,
      selectedSeatId: null,
      isLiveMode: false,
      liveRunId: '',
      connectSourceId: null,
      liveSeatById: new Map(),
      livePositionsByKey: EMPTY_POSITIONS
    })

    expect(switched[0]?.data.shape).toBe('pipeline')
    expect(switched[0]?.measured).toBeUndefined()
    expect(switched[0]?.width).toBeUndefined()
    expect(switched[0]?.height).toBeUndefined()
  })

  it('preserves edge array and element references when edge inputs are unchanged', () => {
    const blueprint = makeHierarchyBlueprint()
    const input = {
      blueprint,
      selectedEdgeId: blueprint.edges[0]?.id ?? null,
      isLiveMode: false,
      liveEdgeById: new Map()
    }

    const initial = reconcileChartFlowEdges([], input)
    expect(initial).toHaveLength(blueprint.edges.length)

    const again = reconcileChartFlowEdges(initial, input)
    expect(again).toBe(initial)

    const selectionChanged = reconcileChartFlowEdges(initial, {
      ...input,
      selectedEdgeId: null
    })
    expect(selectionChanged).not.toBe(initial)
    expect(selectionChanged[0]?.selected).toBe(false)
    expect(selectionChanged[1]).toBe(initial[1])
  })

  it('rounds committed drag-stop coordinates once and omits unchanged seats', () => {
    const existingPositions = new Map<string, ChartPosition>([
      ['director', { x: 240, y: 40 }],
      ['implementer', { x: 100, y: 210 }]
    ])

    const committed = buildCommittedSeatPositions(
      [
        { id: 'director', position: { x: 240.4, y: 39.6 } },
        { id: 'implementer', position: { x: 312.7, y: 149.2 } }
      ],
      existingPositions
    )

    expect(Object.keys(committed)).toEqual(['implementer'])
    expect(committed['implementer']).toEqual({ x: 313, y: 149 })
  })

  it('extracts settled seat moves once for pointer drag stops and keyboard nudges while ignoring in-progress or non-position changes', () => {
    const moves = extractSettledSeatMoves([
      { id: 'director', type: 'select', selected: true },
      { id: 'director', type: 'position', dragging: true, position: { x: 260, y: 60 } },
      { id: 'director', type: 'position', dragging: false, position: { x: 300, y: 80 } },
      { id: 'implementer', type: 'position', dragging: true, position: { x: 120, y: 210 } },
      { id: 'implementer', type: 'position', dragging: false, position: { x: 140, y: 210 } }
    ])

    expect(moves).toEqual([
      { id: 'director', position: { x: 300, y: 80 } },
      { id: 'implementer', position: { x: 140, y: 210 } }
    ])
  })

  it('derives single seat/edge selection and deselection across keyboard and pointer selection updates', () => {
    expect(
      deriveSingleCanvasSelection([{ id: 'director' }, { id: 'implementer' }], [], {
        seatId: 'director',
        edgeId: null
      })
    ).toEqual({ seatId: 'implementer', edgeId: null })

    expect(
      deriveSingleCanvasSelection([], [{ id: 'e_di' }], { seatId: 'implementer', edgeId: null })
    ).toEqual({ seatId: null, edgeId: 'e_di' })

    expect(deriveSingleCanvasSelection([], [], { seatId: null, edgeId: 'e_di' })).toEqual({
      seatId: null,
      edgeId: null
    })
  })
})

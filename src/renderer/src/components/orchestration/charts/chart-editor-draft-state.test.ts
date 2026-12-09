import { describe, expect, it } from 'vitest'
import {
  CHART_EDITOR_MAX_HISTORY,
  isShapeDraftDirty,
  makeInitialChartDraft
} from './chart-editor-draft-state'
import { blueprintSignature } from './orchestration-chart-defaults'
import { useOrchestrationChartEditorStore } from './orchestration-chart-editor-store'

function resetStore(): void {
  useOrchestrationChartEditorStore.setState({
    activeShape: 'hierarchy',
    draftsByShape: {
      hierarchy: makeInitialChartDraft('hierarchy'),
      pipeline: makeInitialChartDraft('pipeline')
    },
    selectedSeatId: null,
    selectedEdgeId: null,
    viewMode: 'edit',
    yamlOpen: false,
    savedCharts: [],
    setupState: null
  })
}

describe('orchestration chart draft state invariants', () => {
  it('CR-54: keeps dirty accurate even after >50 edits overflow undo history', () => {
    resetStore()
    const store = useOrchestrationChartEditorStore.getState()
    expect(
      isShapeDraftDirty(useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy)
    ).toBe(false)

    for (let i = 1; i <= CHART_EDITOR_MAX_HISTORY + 1; i += 1) {
      store.updateMeta({ name: `Team edit ${i}` })
    }
    for (let i = 0; i < CHART_EDITOR_MAX_HISTORY; i += 1) {
      useOrchestrationChartEditorStore.getState().undo()
    }

    const afterMaxUndo = useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy
    expect(afterMaxUndo.blueprint.name).toBe('Team edit 1')
    expect(isShapeDraftDirty(afterMaxUndo)).toBe(true)
  })

  it('CR-44/CR-45: tracks dirty per shape and preserves newer edits made while save is in flight', () => {
    resetStore()
    const store = useOrchestrationChartEditorStore.getState()
    store.updateMeta({ name: 'Edited Hierarchy' })
    const submittedDraft = useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy
    const expectedRevision = submittedDraft.revision
    const submittedSig = blueprintSignature(submittedDraft.blueprint)

    // Switch to pipeline without dirtying pipeline
    useOrchestrationChartEditorStore.getState().setShape('pipeline')
    expect(
      isShapeDraftDirty(useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy)
    ).toBe(true)
    expect(
      isShapeDraftDirty(useOrchestrationChartEditorStore.getState().draftsByShape.pipeline)
    ).toBe(false)

    // Simulate user editing hierarchy while save RPC is still in flight
    useOrchestrationChartEditorStore.getState().setShape('hierarchy')
    useOrchestrationChartEditorStore.getState().updateMeta({ name: 'Newer In-Flight Edit' })

    useOrchestrationChartEditorStore
      .getState()
      .reconcileSavedChart('hierarchy', expectedRevision, submittedSig, {
        ...submittedDraft.blueprint,
        name: 'Edited Hierarchy'
      })
    const afterReconcile = useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy
    expect(afterReconcile.blueprint.name).toBe('Newer In-Flight Edit')
    expect(isShapeDraftDirty(afterReconcile)).toBe(true)
  })

  it('CR-52: handles constructor and __proto__ seat IDs safely when moving seats', () => {
    resetStore()
    const initial = makeInitialChartDraft('hierarchy')
    useOrchestrationChartEditorStore.getState().loadSavedChart({
      ...initial.blueprint,
      seats: [
        {
          id: 'constructor',
          role: 'Lead',
          agentId: 'claude',
          brief: '',
          workspaceMode: 'current',
          position: { x: 10, y: 20 }
        }
      ],
      edges: []
    })

    const positions: Record<string, { x: number; y: number }> = Object.create(null)
    positions['constructor'] = { x: 120, y: 240 }
    useOrchestrationChartEditorStore.getState().moveSeats(positions)

    const updated =
      useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy.blueprint.seats[0]
    expect(updated?.position).toEqual({ x: 120, y: 240 })
  })
})

import { describe, expect, it } from 'vitest'
import { serializeChartToYaml } from '../../../../../shared/orchestration/charts/chart-yaml-codec'
import {
  CHART_EDITOR_MAX_HISTORY,
  hasUnappliedYamlBuffer,
  isShapeDraftDirty,
  makeInitialChartDraft
} from './chart-editor-draft-state'
import { blueprintSignature } from './orchestration-chart-defaults'
import { useOrchestrationChartEditorStore } from './orchestration-chart-editor-store'
import { chartCatalogScopeKey } from './use-chart-catalog'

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
    savedChartsScopeKey: null,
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

  it('preserves unfinished invalid YAML and formatted buffer across navigation and clears on external updates or undo', () => {
    resetStore()
    const store = useOrchestrationChartEditorStore.getState()
    const base = serializeChartToYaml(store.draftsByShape.hierarchy.blueprint)

    // Invalid YAML edit is stored on ShapeDraftState and marks draft dirty across unmount/remount.
    store.setYamlEdit({
      base,
      text: 'seats: [broken',
      errors: [{ path: '$', message: 'Unexpected YAML token', line: 1 }]
    })
    const withInvalidYaml = useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy
    expect(withInvalidYaml.yamlEdit?.text).toBe('seats: [broken')
    expect(isShapeDraftDirty(withInvalidYaml)).toBe(true)

    // External blueprint mutation (without yamlEdit) invalidates stale YAML text and errors.
    store.updateMeta({ name: 'Canvas Rename' })
    const afterCanvasEdit = useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy
    expect(afterCanvasEdit.yamlEdit).toBeNull()

    // Valid YAML edit passes yamlEdit buffer; re-stamped updatedAt stays aligned with serialized base.
    const nextBlueprint = { ...afterCanvasEdit.blueprint, name: 'YAML Rename' }
    store.applyBlueprint(nextBlueprint, {
      yamlEdit: {
        base: serializeChartToYaml(nextBlueprint),
        text: '# preserved formatting\nname: YAML Rename\n',
        errors: []
      }
    })
    const afterYamlApply = useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy
    expect(afterYamlApply.yamlEdit?.text).toBe('# preserved formatting\nname: YAML Rename\n')
    expect(afterYamlApply.yamlEdit?.base).toBe(serializeChartToYaml(afterYamlApply.blueprint))

    // Undo clears any buffered YAML edit.
    useOrchestrationChartEditorStore.getState().undo()
    expect(useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy.yamlEdit).toBeNull()
  })

  it('preserves unapplied invalid YAML when an in-flight save completes, while clearing valid applied buffers', () => {
    resetStore()
    const store = useOrchestrationChartEditorStore.getState()
    store.updateMeta({ name: 'Saved Team' })
    const submitted = useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy
    const expectedRevision = submitted.revision
    const submittedSig = blueprintSignature(submitted.blueprint)

    // User types invalid YAML while the save RPC is in flight (revision stays unchanged).
    store.setYamlEdit({
      base: serializeChartToYaml(submitted.blueprint),
      text: 'seats:\n  - id: [broken',
      errors: [{ path: '$', message: 'Unexpected token', line: 2 }]
    })

    const savedBlueprint = {
      ...submitted.blueprint,
      updatedAt: '2026-12-09T12:00:00.000Z'
    }
    store.reconcileSavedChart('hierarchy', expectedRevision, submittedSig, savedBlueprint)

    const afterSaveWithErrors = useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy
    expect(afterSaveWithErrors.yamlEdit?.text).toBe('seats:\n  - id: [broken')
    expect(afterSaveWithErrors.yamlEdit?.errors).toHaveLength(1)
    expect(afterSaveWithErrors.yamlEdit?.base).toBe(
      serializeChartToYaml(afterSaveWithErrors.blueprint)
    )
    expect(isShapeDraftDirty(afterSaveWithErrors)).toBe(true)

    // Reconciling with a valid (error-free) buffer clears yamlEdit and marks draft clean.
    store.setYamlEdit({
      base: serializeChartToYaml(afterSaveWithErrors.blueprint),
      text: serializeChartToYaml(afterSaveWithErrors.blueprint),
      errors: []
    })
    const expectedCleanRevision =
      useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy.revision
    store.reconcileSavedChart(
      'hierarchy',
      expectedCleanRevision,
      blueprintSignature(savedBlueprint),
      savedBlueprint
    )
    const afterCleanSave = useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy
    expect(afterCleanSave.yamlEdit).toBeNull()
    expect(isShapeDraftDirty(afterCleanSave)).toBe(false)
  })

  it('keeps unapplied cross-shape YAML until confirmed and clears source yamlEdit when applied to destination shape', () => {
    resetStore()
    const store = useOrchestrationChartEditorStore.getState()
    const sourceBp = store.draftsByShape.hierarchy.blueprint
    const destBp = {
      ...store.draftsByShape.pipeline.blueprint,
      name: 'Edited Pipeline Team'
    }

    // Pending cross-shape YAML kept on source shape while confirmation dialog is open.
    store.setYamlEdit({
      base: serializeChartToYaml(sourceBp),
      text: serializeChartToYaml({ ...sourceBp, shape: 'pipeline' }),
      errors: [],
      unapplied: true
    })
    const pendingSource = useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy
    expect(hasUnappliedYamlBuffer(pendingSource)).toBe(true)
    expect(isShapeDraftDirty(pendingSource)).toBe(true)

    // In-flight save on source keeps the unapplied buffer until user resolves the confirmation.
    store.reconcileSavedChart('hierarchy', pendingSource.revision, blueprintSignature(sourceBp), {
      ...sourceBp,
      updatedAt: '2026-12-11T00:00:00.000Z'
    })
    expect(
      useOrchestrationChartEditorStore.getState().draftsByShape.hierarchy.yamlEdit?.unapplied
    ).toBe(true)

    // Once user confirms applying to pipeline, source unapplied yamlEdit clears and pipeline updates.
    store.applyBlueprint(destBp, {
      yamlEdit: {
        base: serializeChartToYaml(destBp),
        text: serializeChartToYaml(destBp),
        errors: []
      }
    })
    const finalState = useOrchestrationChartEditorStore.getState()
    expect(finalState.activeShape).toBe('pipeline')
    expect(finalState.draftsByShape.hierarchy.yamlEdit).toBeNull()
    expect(finalState.draftsByShape.pipeline.blueprint.name).toBe('Edited Pipeline Team')
  })

  it('associates savedCharts with explicit target and workspace scope keys', () => {
    resetStore()
    const scopeA = chartCatalogScopeKey({ kind: 'local' }, 'ws_a')
    const scopeB = chartCatalogScopeKey(
      { kind: 'environment', environmentId: 'env_remote' },
      'ws_a'
    )
    const scopeC = chartCatalogScopeKey({ kind: 'local' }, 'ws_b')
    expect(scopeA).not.toBe(scopeB)
    expect(scopeA).not.toBe(scopeC)

    const store = useOrchestrationChartEditorStore.getState()
    const chartA = { ...store.draftsByShape.hierarchy.blueprint, id: 'c_a' }
    store.setSavedCharts([chartA], scopeA)
    const afterSet = useOrchestrationChartEditorStore.getState()
    expect(afterSet.savedCharts).toEqual([chartA])
    expect(afterSet.savedChartsScopeKey).toBe(scopeA)
  })
})

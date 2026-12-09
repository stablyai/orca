import { create } from 'zustand'
import { canConnectChartSeats } from '../../../../../shared/orchestration/charts/chart-graph-validation'
import {
  expectedEdgeKindForShape,
  type ChartEdge,
  type ChartPosition,
  type ChartSeat,
  type ChartShape,
  type OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import { normalizeChartSlug } from '../../../../../shared/orchestration/charts/chart-slug'
import { autoLayoutChartBlueprint } from './chart-auto-layout'
import {
  applyDraftUpdate,
  makeInitialChartDraft,
  reconcileSavedDraft,
  setDraftYamlEdit,
  stepDraftHistory,
  type ChartYamlDraftEdit,
  type ShapeDraftState
} from './chart-editor-draft-state'
import type { ChartSetupProgressState } from './chart-rpc-client'
import {
  blueprintSignature,
  convertChartBlueprintShape,
  nextSeatId,
  type ChartRoleTemplate
} from './orchestration-chart-defaults'

export type { ChartSetupProgressState }

export type OrchestrationChartEditorState = {
  activeShape: ChartShape
  draftsByShape: Record<ChartShape, ShapeDraftState>
  selectedSeatId: string | null
  selectedEdgeId: string | null
  viewMode: 'edit' | 'live'
  yamlOpen: boolean
  savedCharts: OrchestrationChartBlueprint[]
  chartsLoading: boolean
  setupState: ChartSetupProgressState | null

  setShape: (shape: ChartShape) => void
  convertShape: (targetShape: ChartShape) => void
  applyBlueprint: (
    next: OrchestrationChartBlueprint,
    options?: { recordHistory?: boolean; markSaved?: boolean; yamlEdit?: ChartYamlDraftEdit | null }
  ) => void
  setYamlEdit: (yamlEdit: ChartYamlDraftEdit | null) => void
  reconcileSavedChart: (
    shape: ChartShape,
    expectedRevision: number,
    submittedSignature: string,
    savedBlueprint: OrchestrationChartBlueprint
  ) => void
  loadSavedChart: (blueprint: OrchestrationChartBlueprint) => void
  updateMeta: (
    patch: Partial<Pick<OrchestrationChartBlueprint, 'name' | 'slug' | 'scope' | 'projectId'>>
  ) => void
  updateSeat: (seatId: string, patch: Partial<ChartSeat>) => void
  addSeat: (template: ChartRoleTemplate, position?: ChartPosition) => string
  removeSeat: (seatId: string) => void
  connectSeats: (sourceId: string, targetId: string) => boolean
  updateEdge: (edgeId: string, patch: Partial<ChartEdge>) => void
  removeEdge: (edgeId: string) => void
  moveSeats: (positions: Record<string, ChartPosition>, recordHistory?: boolean) => void
  autoLayout: () => void
  undo: () => void
  redo: () => void
  setSelection: (seatId: string | null, edgeId: string | null) => void
  setViewMode: (mode: 'edit' | 'live') => void
  setYamlOpen: (open: boolean) => void
  setSavedCharts: (charts: OrchestrationChartBlueprint[], loading?: boolean) => void
  setSetupState: (next: ChartSetupProgressState | null) => void
}

export const useOrchestrationChartEditorStore = create<OrchestrationChartEditorState>(
  (set, get) => {
    const applyHistoryStep = (direction: 'undo' | 'redo') =>
      set((state) => {
        const next = stepDraftHistory(state.draftsByShape[state.activeShape], direction)
        if (!next) {
          return state
        }
        return {
          selectedSeatId: null,
          selectedEdgeId: null,
          draftsByShape: { ...state.draftsByShape, [state.activeShape]: next }
        }
      })

    return {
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
      chartsLoading: false,
      setupState: null,

      setShape: (shape) => set({ activeShape: shape, selectedSeatId: null, selectedEdgeId: null }),

      convertShape: (targetShape) =>
        set((state) => ({
          activeShape: targetShape,
          selectedSeatId: null,
          selectedEdgeId: null,
          draftsByShape: applyDraftUpdate(
            state.draftsByShape,
            targetShape,
            convertChartBlueprintShape(
              state.draftsByShape[state.activeShape].blueprint,
              targetShape
            )
          )
        })),

      applyBlueprint: (next, options) =>
        set((state) => ({
          activeShape: next.shape,
          draftsByShape: applyDraftUpdate(state.draftsByShape, next.shape, next, options)
        })),

      setYamlEdit: (yamlEdit) =>
        set((state) => ({
          draftsByShape: setDraftYamlEdit(state.draftsByShape, state.activeShape, yamlEdit)
        })),

      reconcileSavedChart: (shape, expectedRevision, submittedSignature, savedBlueprint) =>
        set((state) => ({
          draftsByShape: reconcileSavedDraft(
            state.draftsByShape,
            shape,
            expectedRevision,
            submittedSignature,
            savedBlueprint
          )
        })),

      loadSavedChart: (blueprint) =>
        set((state) => {
          const sig = blueprintSignature(blueprint)
          const current = state.draftsByShape[blueprint.shape]
          return {
            activeShape: blueprint.shape,
            selectedSeatId: null,
            selectedEdgeId: null,
            draftsByShape: {
              ...state.draftsByShape,
              [blueprint.shape]: {
                blueprint,
                baselineSignature: sig,
                savedSignature: sig,
                revision: current.revision + 1,
                past: [],
                future: [],
                yamlEdit: null
              }
            }
          }
        }),

      updateMeta: (patch) =>
        set((state) => {
          const bp = state.draftsByShape[state.activeShape].blueprint
          const name = patch.name ?? bp.name
          const autoSlug =
            patch.name !== undefined && bp.slug === normalizeChartSlug(bp.name)
              ? normalizeChartSlug(name)
              : bp.slug
          return {
            draftsByShape: applyDraftUpdate(state.draftsByShape, state.activeShape, {
              ...bp,
              ...patch,
              name,
              slug: patch.slug ?? autoSlug
            })
          }
        }),

      updateSeat: (seatId, patch) =>
        set((state) => {
          const bp = state.draftsByShape[state.activeShape].blueprint
          return {
            draftsByShape: applyDraftUpdate(state.draftsByShape, state.activeShape, {
              ...bp,
              seats: bp.seats.map((seat) => (seat.id === seatId ? { ...seat, ...patch } : seat))
            })
          }
        }),

      addSeat: (template, position) => {
        const bp = get().draftsByShape[get().activeShape].blueprint
        const id = nextSeatId(bp, template.role)
        const fallback = {
          x: 80 + (bp.seats.length % 4) * 240,
          y: 80 + Math.floor(bp.seats.length / 4) * 150
        }
        const newSeat: ChartSeat = {
          id,
          role: template.role,
          agentId: template.agentId,
          brief: template.brief,
          workspaceMode: template.workspaceMode,
          position: position ?? fallback
        }
        set((prev) => ({
          selectedSeatId: id,
          selectedEdgeId: null,
          draftsByShape: applyDraftUpdate(prev.draftsByShape, prev.activeShape, {
            ...bp,
            seats: [...bp.seats, newSeat]
          })
        }))
        return id
      },

      removeSeat: (seatId) =>
        set((state) => {
          const bp = state.draftsByShape[state.activeShape].blueprint
          return {
            selectedSeatId: state.selectedSeatId === seatId ? null : state.selectedSeatId,
            draftsByShape: applyDraftUpdate(state.draftsByShape, state.activeShape, {
              ...bp,
              seats: bp.seats.filter((seat) => seat.id !== seatId),
              edges: bp.edges.filter((edge) => edge.source !== seatId && edge.target !== seatId)
            })
          }
        }),

      connectSeats: (sourceId, targetId) => {
        const bp = get().draftsByShape[get().activeShape].blueprint
        if (!canConnectChartSeats(bp, sourceId, targetId).valid) {
          return false
        }
        const edge: ChartEdge = {
          id: `e_${sourceId}_${targetId}_${Math.random().toString(36).slice(2, 6)}`,
          source: sourceId,
          target: targetId,
          kind: expectedEdgeKindForShape(bp.shape)
        }
        set((prev) => ({
          selectedSeatId: null,
          selectedEdgeId: edge.id,
          draftsByShape: applyDraftUpdate(prev.draftsByShape, prev.activeShape, {
            ...bp,
            edges: [...bp.edges, edge]
          })
        }))
        return true
      },

      updateEdge: (edgeId, patch) =>
        set((state) => {
          const bp = state.draftsByShape[state.activeShape].blueprint
          return {
            draftsByShape: applyDraftUpdate(state.draftsByShape, state.activeShape, {
              ...bp,
              edges: bp.edges.map((edge) => (edge.id === edgeId ? { ...edge, ...patch } : edge))
            })
          }
        }),

      removeEdge: (edgeId) =>
        set((state) => {
          const bp = state.draftsByShape[state.activeShape].blueprint
          return {
            selectedEdgeId: state.selectedEdgeId === edgeId ? null : state.selectedEdgeId,
            draftsByShape: applyDraftUpdate(state.draftsByShape, state.activeShape, {
              ...bp,
              edges: bp.edges.filter((edge) => edge.id !== edgeId)
            })
          }
        }),

      moveSeats: (positions, recordHistory = true) =>
        set((state) => {
          const bp = state.draftsByShape[state.activeShape].blueprint
          return {
            draftsByShape: applyDraftUpdate(
              state.draftsByShape,
              state.activeShape,
              {
                ...bp,
                seats: bp.seats.map((s) =>
                  Object.hasOwn(positions, s.id) && positions[s.id]
                    ? { ...s, position: positions[s.id]! }
                    : s
                )
              },
              { recordHistory }
            )
          }
        }),

      autoLayout: () =>
        set((state) => ({
          draftsByShape: applyDraftUpdate(
            state.draftsByShape,
            state.activeShape,
            autoLayoutChartBlueprint(state.draftsByShape[state.activeShape].blueprint)
          )
        })),

      undo: () => applyHistoryStep('undo'),
      redo: () => applyHistoryStep('redo'),

      setSelection: (seatId, edgeId) => set({ selectedSeatId: seatId, selectedEdgeId: edgeId }),
      setViewMode: (viewMode) => set({ viewMode }),
      setYamlOpen: (yamlOpen) => set({ yamlOpen }),
      setSavedCharts: (savedCharts, chartsLoading = false) => set({ savedCharts, chartsLoading }),
      setSetupState: (setupState) => set({ setupState })
    }
  }
)

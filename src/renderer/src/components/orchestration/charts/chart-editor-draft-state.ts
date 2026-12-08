import type {
  ChartShape,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import { blueprintSignature, createDefaultChartBlueprint } from './orchestration-chart-defaults'

export const CHART_EDITOR_MAX_HISTORY = 50

export type ShapeDraftState = {
  blueprint: OrchestrationChartBlueprint
  savedSignature: string | null
  past: OrchestrationChartBlueprint[]
  future: OrchestrationChartBlueprint[]
}

export function makeInitialChartDraft(shape: ChartShape): ShapeDraftState {
  return {
    blueprint: createDefaultChartBlueprint(shape),
    savedSignature: null,
    past: [],
    future: []
  }
}

export function applyDraftUpdate(
  draftsByShape: Record<ChartShape, ShapeDraftState>,
  shape: ChartShape,
  nextBlueprint: OrchestrationChartBlueprint,
  options?: { recordHistory?: boolean; markSaved?: boolean }
): Record<ChartShape, ShapeDraftState> {
  const current = draftsByShape[shape]
  const recordHistory = options?.recordHistory !== false
  const stamped: OrchestrationChartBlueprint = {
    ...nextBlueprint,
    updatedAt: options?.markSaved ? nextBlueprint.updatedAt : new Date().toISOString()
  }
  const nextPast =
    recordHistory && blueprintSignature(current.blueprint) !== blueprintSignature(stamped)
      ? [...current.past.slice(-(CHART_EDITOR_MAX_HISTORY - 1)), current.blueprint]
      : current.past
  return {
    ...draftsByShape,
    [shape]: {
      blueprint: stamped,
      savedSignature: options?.markSaved ? blueprintSignature(stamped) : current.savedSignature,
      past: nextPast,
      future: recordHistory ? [] : current.future
    }
  }
}

export function selectActiveChartDraft(state: {
  activeShape: ChartShape
  draftsByShape: Record<ChartShape, ShapeDraftState>
}): ShapeDraftState {
  return state.draftsByShape[state.activeShape]
}

export function isActiveChartDirty(state: {
  activeShape: ChartShape
  draftsByShape: Record<ChartShape, ShapeDraftState>
}): boolean {
  const draft = state.draftsByShape[state.activeShape]
  return draft.savedSignature
    ? blueprintSignature(draft.blueprint) !== draft.savedSignature
    : draft.past.length > 0
}

import type {
  ChartPosition,
  ChartSeat,
  ChartShape,
  OrchestrationChartBlueprint
} from '../../../../../shared/orchestration/charts/chart-schema'
import { normalizeChartSlug } from '../../../../../shared/orchestration/charts/chart-slug'
import {
  serializeChartToYaml,
  type ChartYamlParseError
} from '../../../../../shared/orchestration/charts/chart-yaml-codec'
import {
  blueprintSignature,
  createDefaultChartBlueprint,
  nextSeatId,
  type ChartRoleTemplate
} from './orchestration-chart-defaults'

export const CHART_EDITOR_MAX_HISTORY = 50

export type ChartYamlDraftEdit = {
  base: string
  text: string
  errors: ChartYamlParseError[]
  unapplied?: boolean
}

export type ShapeDraftState = {
  blueprint: OrchestrationChartBlueprint
  baselineSignature: string
  savedSignature: string | null
  revision: number
  past: OrchestrationChartBlueprint[]
  future: OrchestrationChartBlueprint[]
  yamlEdit: ChartYamlDraftEdit | null
}

export function makeInitialChartDraft(shape: ChartShape): ShapeDraftState {
  const initial = createDefaultChartBlueprint(shape)
  return {
    blueprint: initial,
    baselineSignature: blueprintSignature(initial),
    savedSignature: null,
    revision: 0,
    past: [],
    future: [],
    yamlEdit: null
  }
}

export function applyDraftUpdate(
  draftsByShape: Record<ChartShape, ShapeDraftState>,
  shape: ChartShape,
  nextBlueprint: OrchestrationChartBlueprint,
  options?: { recordHistory?: boolean; markSaved?: boolean; yamlEdit?: ChartYamlDraftEdit | null }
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
  const nextSig = options?.markSaved ? blueprintSignature(stamped) : null
  const nextYamlEdit = options?.yamlEdit
    ? { ...options.yamlEdit, base: serializeChartToYaml(stamped) }
    : null
  return {
    ...draftsByShape,
    [shape]: {
      blueprint: stamped,
      baselineSignature: nextSig ?? current.baselineSignature,
      savedSignature: nextSig ?? current.savedSignature,
      revision: current.revision + 1,
      past: nextPast,
      future: recordHistory ? [] : current.future,
      yamlEdit: nextYamlEdit
    }
  }
}

export function setDraftYamlEdit(
  draftsByShape: Record<ChartShape, ShapeDraftState>,
  shape: ChartShape,
  yamlEdit: ChartYamlDraftEdit | null
): Record<ChartShape, ShapeDraftState> {
  return {
    ...draftsByShape,
    [shape]: {
      ...draftsByShape[shape],
      yamlEdit
    }
  }
}

export function selectActiveChartDraft(state: {
  activeShape: ChartShape
  draftsByShape: Record<ChartShape, ShapeDraftState>
}): ShapeDraftState {
  return state.draftsByShape[state.activeShape]
}

export function hasUnappliedYamlErrors(draft: Pick<ShapeDraftState, 'yamlEdit'>): boolean {
  return draft.yamlEdit !== null && draft.yamlEdit.errors.length > 0
}

export function hasUnappliedYamlBuffer(draft: Pick<ShapeDraftState, 'yamlEdit'>): boolean {
  return (
    draft.yamlEdit !== null &&
    (draft.yamlEdit.errors.length > 0 || draft.yamlEdit.unapplied === true)
  )
}

export function isShapeDraftDirty(draft: ShapeDraftState): boolean {
  const reference = draft.savedSignature ?? draft.baselineSignature
  return blueprintSignature(draft.blueprint) !== reference || hasUnappliedYamlBuffer(draft)
}

export function isActiveChartDirty(state: {
  activeShape: ChartShape
  draftsByShape: Record<ChartShape, ShapeDraftState>
}): boolean {
  return isShapeDraftDirty(state.draftsByShape[state.activeShape])
}

export function reconcileSavedDraft(
  draftsByShape: Record<ChartShape, ShapeDraftState>,
  shape: ChartShape,
  expectedRevision: number,
  submittedSignature: string,
  savedBlueprint: OrchestrationChartBlueprint
): Record<ChartShape, ShapeDraftState> {
  const draft = draftsByShape[shape]
  if (draft.revision === expectedRevision) {
    return applyDraftUpdate(draftsByShape, shape, savedBlueprint, {
      recordHistory: false,
      markSaved: true,
      yamlEdit: hasUnappliedYamlBuffer(draft) ? draft.yamlEdit : null
    })
  }
  return {
    ...draftsByShape,
    [shape]: {
      ...draft,
      baselineSignature: submittedSignature,
      savedSignature: submittedSignature
    }
  }
}

export function stepDraftHistory(
  draft: ShapeDraftState,
  direction: 'undo' | 'redo'
): ShapeDraftState | null {
  if (direction === 'undo') {
    const previous = draft.past.at(-1)
    if (!previous) {
      return null
    }
    return {
      ...draft,
      blueprint: previous,
      revision: draft.revision + 1,
      past: draft.past.slice(0, -1),
      future: [draft.blueprint, ...draft.future].slice(0, CHART_EDITOR_MAX_HISTORY),
      yamlEdit: null
    }
  }
  const next = draft.future[0]
  if (!next) {
    return null
  }
  return {
    ...draft,
    blueprint: next,
    revision: draft.revision + 1,
    past: [...draft.past.slice(-(CHART_EDITOR_MAX_HISTORY - 1)), draft.blueprint],
    future: draft.future.slice(1),
    yamlEdit: null
  }
}

export function updateBlueprintMetaFields(
  bp: OrchestrationChartBlueprint,
  patch: Partial<Pick<OrchestrationChartBlueprint, 'name' | 'slug' | 'scope' | 'projectId'>>
): OrchestrationChartBlueprint {
  const name = patch.name ?? bp.name
  const autoSlug =
    patch.name !== undefined && bp.slug === normalizeChartSlug(bp.name)
      ? normalizeChartSlug(name)
      : bp.slug
  return { ...bp, ...patch, name, slug: patch.slug ?? autoSlug }
}

export function buildTemplateSeat(
  bp: OrchestrationChartBlueprint,
  template: ChartRoleTemplate,
  position?: ChartPosition
): ChartSeat {
  const fallback = {
    x: 80 + (bp.seats.length % 4) * 240,
    y: 80 + Math.floor(bp.seats.length / 4) * 150
  }
  return {
    id: nextSeatId(bp, template.role),
    role: template.role,
    agentId: template.agentId,
    brief: template.brief,
    workspaceMode: template.workspaceMode,
    position: position ?? fallback
  }
}

import type { ModelInfo } from '../generated/acp-protocol.generated'
import type { StructuredAgentListedSelection } from '../../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { AcpListedModelChoice, AcpModelVariantFamilies } from './acp-dialect'
import {
  ANTIGRAVITY_EFFORT_LEVELS,
  parseAntigravityLevelModelId,
  type AntigravityEffortLevel
} from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-antigravity'

const EFFORT_LABELS: Readonly<Record<AntigravityEffortLevel, string>> = {
  none: 'None',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Extra high',
  max: 'Max'
}

const ORCHESTRATOR_EFFORT_LEVELS = ['low', 'medium', 'high'] as const

// agy accepts --effort on unsuffixed Orchestrator models without changing their id.
function orchestratorEfforts(modelId: string) {
  if (!modelId.includes('orchestrator') || parseAntigravityLevelModelId(modelId)) {
    return undefined
  }
  return {
    efforts: ORCHESTRATOR_EFFORT_LEVELS.map((value) => ({ value, label: EFFORT_LABELS[value] }))
  }
}

function effortLabel(name: string, level: AntigravityEffortLevel): string {
  return /\(([^()]+)\)$/.exec(name)?.[1] ?? EFFORT_LABELS[level]
}

function familyLabel(name: string, separator: '-' | ':', level: AntigravityEffortLevel): string {
  const stripped = name.replace(/\s*\([^()]+\)$/, '')
  if (stripped !== name) {
    return stripped
  }
  const suffix = `${separator}${level}`
  return separator === ':' && stripped.endsWith(suffix)
    ? stripped.slice(0, -suffix.length)
    : stripped
}

function colonFamilyCounts(models: readonly { id: string }[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const model of models) {
    const parsed = parseAntigravityLevelModelId(model.id)
    if (parsed?.separator === ':') {
      counts.set(parsed.family, (counts.get(parsed.family) ?? 0) + 1)
    }
  }
  return counts
}

function colonVariantEfforts(family: string, models: readonly { id: string; label: string }[]) {
  const efforts = ANTIGRAVITY_EFFORT_LEVELS.flatMap((value) => {
    const variant = models.find((model) => model.id === `${family}:${value}`)
    return variant ? [{ value, label: effortLabel(variant.label, value) }] : []
  })
  return efforts.length > 1 ? { efforts } : undefined
}

/** Efforts of a listed model family from per-effort variants (`<family>:<level>` with or without a
 *  base entry, or `<family>-<level>` when `<family>` is not itself a model). */
export function antigravityFamilyEfforts(family: string, models: readonly ModelInfo[]) {
  const colon = colonVariantEfforts(
    family,
    models.map((model) => ({ id: model.modelId, label: model.name }))
  )
  if (colon) {
    return colon
  }
  if (models.some((model) => model.modelId === family)) {
    return orchestratorEfforts(family) ?? { efforts: [], effortsKnown: false as const }
  }
  const efforts = ANTIGRAVITY_EFFORT_LEVELS.flatMap((value) => {
    const variant = models.find((model) => model.modelId === `${family}-${value}`)
    return variant ? [{ value, label: effortLabel(variant.name, value) }] : []
  })
  return efforts.length > 0 ? { efforts } : undefined
}

/** The model choices a chat offers: a family for levels listed as `<family>-<level>` (two or more,
 *  when `<family>` isn't a model itself) or `<family>:<level>` (two or more, even with a base id). */
export function antigravityModelChoices(
  models: readonly Pick<ModelInfo, 'modelId' | 'name'>[]
): { id: string; label: string }[] {
  const ids = new Set(models.map((model) => model.modelId))
  const levels = new Map<string, number>()
  for (const model of models) {
    const parsed = parseAntigravityLevelModelId(model.modelId)
    if (parsed && (parsed.separator === ':' || !ids.has(parsed.family))) {
      levels.set(parsed.family, (levels.get(parsed.family) ?? 0) + 1)
    }
  }
  const choices = new Map<string, string>()
  for (const model of models) {
    const parsed = parseAntigravityLevelModelId(model.modelId)
    if (
      parsed &&
      (parsed.separator === ':' || !ids.has(parsed.family)) &&
      (levels.get(parsed.family) ?? 0) > 1
    ) {
      if (!choices.has(parsed.family)) {
        choices.set(parsed.family, familyLabel(model.name, parsed.separator, parsed.level))
      }
    } else {
      choices.set(model.modelId, model.name)
    }
  }
  return [...choices].map(([id, label]) => ({ id, label }))
}

/** A level id as the family row and level a chat lists in its place; null when the listing names
 *  the id itself or the family does not offer that level and the requested effort. */
export const antigravityListedFamilySelection: StructuredAgentListedSelection = (
  options,
  listed
) => {
  const parsed = parseAntigravityLevelModelId(options.model ?? '')
  if (!parsed) {
    return null
  }
  const offered = listed
    .find((model) => model.id === parsed.family)
    ?.efforts.map(({ value }) => value)
  const effort = options.effort ?? parsed.level
  return offered?.includes(parsed.level) &&
    offered.includes(effort) &&
    !listed.some((model) => model.id === options.model)
    ? { ...options, model: parsed.family, effort }
    : null
}

/** agy acp groups built-in `-<level>` models itself, but exposes custom `:<level>` gateway models
 *  flatly on the `model` select with no `thought_level` option. */
export const ANTIGRAVITY_MODEL_VARIANT_FAMILIES: AcpModelVariantFamilies = {
  collapseChoices: (models) => {
    const counts = colonFamilyCounts(models)
    const collapsed = new Map<string, AcpListedModelChoice>()
    for (const model of models) {
      const parsed = parseAntigravityLevelModelId(model.id)
      if (parsed?.separator === ':' && (counts.get(parsed.family) ?? 0) > 1) {
        if (!collapsed.has(parsed.family)) {
          collapsed.set(parsed.family, {
            id: parsed.family,
            label: familyLabel(model.label, ':', parsed.level),
            ...(model.description ? { description: model.description } : {})
          })
        }
      } else {
        collapsed.set(model.id, model)
      }
    }
    return [...collapsed.values()]
  },
  splitCurrent: (modelId, rawModels) => {
    const parsed = parseAntigravityLevelModelId(modelId)
    if (parsed?.separator !== ':') {
      return null
    }
    return (colonFamilyCounts(rawModels).get(parsed.family) ?? 0) > 1
      ? { model: parsed.family, effort: parsed.level }
      : null
  },
  resolveModelId: (family, effort, rawModels, currentRawModel) => {
    if ((colonFamilyCounts(rawModels).get(family) ?? 0) <= 1) {
      return null
    }
    if (effort !== undefined) {
      const candidate = `${family}:${effort}`
      return rawModels.some((model) => model.id === candidate) ? candidate : null
    }
    // A running variant of the family stays, so picking its row does not drop the effort.
    if (currentRawModel) {
      const current = parseAntigravityLevelModelId(currentRawModel)
      if (
        current?.separator === ':' &&
        current.family === family &&
        rawModels.some((model) => model.id === currentRawModel)
      ) {
        return currentRawModel
      }
    }
    if (rawModels.some((model) => model.id === family)) {
      return family
    }
    return (
      rawModels.find((model) => {
        const parsed = parseAntigravityLevelModelId(model.id)
        return parsed?.separator === ':' && parsed.family === family
      })?.id ?? null
    )
  },
  efforts: (family, rawModels) =>
    colonVariantEfforts(family, rawModels) ??
    (rawModels.some((model) => model.id === family) ? orchestratorEfforts(family) : undefined)
}

import type { ModelInfo, SessionConfigOption } from '../generated/acp-protocol.generated'
import { groupedSelectorVariants } from '../options/acp-option-write-resolution'
import { acpSelectChoices } from '../options/acp-select-choices'
import type {
  StructuredAgentListedSelection,
  StructuredAgentSwitchedEffort
} from '../../native-chat/agent-session-wire/providers/structured-agent-definition'
import type { AgentSessionOptionChoice } from '../../../shared/agent-session/agent-session-wire'
import type {
  AcpAdvertisedEfforts,
  AcpListedModelChoice,
  AcpModelVariantFamilies
} from './acp-dialect'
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

function collectOrderedEfforts(
  levels: ReadonlyMap<AntigravityEffortLevel, string>
): AgentSessionOptionChoice[] {
  return ANTIGRAVITY_EFFORT_LEVELS.flatMap((value) => {
    const label = levels.get(value)
    return label !== undefined ? [{ value, label }] : []
  })
}

function hasMultipleColonVariants(family: string, models: readonly { id: string }[]): boolean {
  const prefix = `${family}:`
  let count = 0
  for (const model of models) {
    if (!model.id.startsWith(prefix)) {
      continue
    }
    const parsed = parseAntigravityLevelModelId(model.id)
    if (parsed?.separator === ':' && parsed.family === family) {
      count += 1
      if (count > 1) {
        return true
      }
    }
  }
  return false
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
  const prefix = `${family}:`
  const levels = new Map<AntigravityEffortLevel, string>()
  for (const model of models) {
    if (!model.id.startsWith(prefix)) {
      continue
    }
    const parsed = parseAntigravityLevelModelId(model.id)
    if (parsed?.separator === ':' && parsed.family === family && !levels.has(parsed.level)) {
      levels.set(parsed.level, effortLabel(model.label, parsed.level))
    }
  }
  return levels.size > 1 ? { efforts: collectOrderedEfforts(levels) } : undefined
}

function indexColonVariantEfforts(
  models: readonly { id: string; label: string }[]
): Map<string, AcpAdvertisedEfforts> {
  const byFamily = new Map<string, Map<AntigravityEffortLevel, string>>()
  for (const model of models) {
    const parsed = parseAntigravityLevelModelId(model.id)
    if (parsed?.separator !== ':') {
      continue
    }
    let levels = byFamily.get(parsed.family)
    if (!levels) {
      levels = new Map()
      byFamily.set(parsed.family, levels)
    }
    if (!levels.has(parsed.level)) {
      levels.set(parsed.level, effortLabel(model.label, parsed.level))
    }
  }
  const result = new Map<string, AcpAdvertisedEfforts>()
  for (const [family, levels] of byFamily) {
    if (levels.size > 1) {
      result.set(family, { efforts: collectOrderedEfforts(levels) })
    }
  }
  return result
}

/** Efforts of listed model families from per-effort variants (`<family>:<level>` with or without a
 *  base entry, or `<family>-<level>` when `<family>` is not itself a model), and of agy's grouped
 *  selectors for those families. */
export function antigravityFamilyEfforts(
  models: readonly ModelInfo[],
  modelOption: Extract<SessionConfigOption, { type: 'select' }> | null
): Map<string, AcpAdvertisedEfforts> {
  const ids = new Set<string>()
  const colonByFamily = new Map<string, Map<AntigravityEffortLevel, string>>()
  const hyphenByFamily = new Map<string, Map<AntigravityEffortLevel, string>>()
  for (const model of models) {
    ids.add(model.modelId)
    const parsed = parseAntigravityLevelModelId(model.modelId)
    if (!parsed) {
      continue
    }
    const target = parsed.separator === ':' ? colonByFamily : hyphenByFamily
    let levels = target.get(parsed.family)
    if (!levels) {
      levels = new Map()
      target.set(parsed.family, levels)
    }
    if (!levels.has(parsed.level)) {
      levels.set(parsed.level, effortLabel(model.name, parsed.level))
    }
  }
  const result = new Map<string, AcpAdvertisedEfforts>()
  for (const [family, levels] of hyphenByFamily) {
    if (!ids.has(family) && levels.size > 0) {
      result.set(family, { efforts: collectOrderedEfforts(levels) })
    }
  }
  // Colon variants outrank hyphen variants for the same family.
  for (const [family, levels] of colonByFamily) {
    if (levels.size > 1) {
      result.set(family, { efforts: collectOrderedEfforts(levels), levelVariants: true })
    }
  }
  if (!modelOption) {
    return result
  }
  const choices = acpSelectChoices(modelOption)
  const selectors = new Set(
    choices.flatMap(({ value }) => (ids.has(value) || result.has(value) ? [] : [value]))
  )
  for (const [id, variants] of groupedSelectorVariants(selectors, choices, models)) {
    const efforts = ANTIGRAVITY_EFFORT_LEVELS.flatMap((value) => {
      const variant = variants.get(value)
      return variant ? [{ value, label: effortLabel(variant.name, value) }] : []
    })
    // Only the selector's own variants resolve on write, and a non-standard level has no effort.
    if (efforts.length === variants.size) {
      result.set(id, { efforts })
    }
  }
  return result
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

/** agy keeps a built-in model's level across a model switch, stepping down to the nearest lower one
 *  the new model offers (probed on agy 1.5.28). None where nothing at or below is offered, which is
 *  unprobed, for a gateway's `:<level>` models, which carry no level, or for an unobserved menu. */
export const antigravitySwitchedEffort: StructuredAgentSwitchedEffort = (recorded, row) => {
  const ran = parseAntigravityLevelModelId(recorded)
  if (ran?.separator !== '-' || row.levelVariants || row.effortsKnown === false) {
    return undefined
  }
  return ANTIGRAVITY_EFFORT_LEVELS.slice(
    0,
    ANTIGRAVITY_EFFORT_LEVELS.indexOf(ran.level) + 1
  ).findLast((level) => row.efforts.some(({ value }) => value === level))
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
            levelVariants: true,
            ...(model.description ? { description: model.description } : {})
          })
        }
      } else {
        // A gateway family's base id is its row too.
        const variants = (counts.get(model.id) ?? 0) > 1
        collapsed.set(model.id, variants ? { ...model, levelVariants: true } : model)
      }
    }
    return [...collapsed.values()]
  },
  splitCurrent: (modelId, rawModels) => {
    const parsed = parseAntigravityLevelModelId(modelId)
    if (parsed?.separator !== ':') {
      return null
    }
    return hasMultipleColonVariants(parsed.family, rawModels)
      ? { model: parsed.family, effort: parsed.level }
      : null
  },
  resolveModelId: (family, effort, rawModels, currentRawModel) => {
    if (!hasMultipleColonVariants(family, rawModels)) {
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
  efforts: (family, rawModels) => colonVariantEfforts(family, rawModels),
  effortsByFamily: indexColonVariantEfforts
}

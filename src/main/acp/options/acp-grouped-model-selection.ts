import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { SessionConfigOption, SessionModelState } from '../generated/acp-protocol.generated'
import { groupedFamilySelector, groupedSelectorVariants } from './acp-option-write-resolution'
import { acpSelectByCategory, acpSelectChoices } from './acp-select-choices'

export type AcpGroupedModelOptionsSource = {
  readonly dialect: Pick<AcpDialect, 'modelVariantFamilies'>
  readonly configOptions: readonly SessionConfigOption[]
  sessionModels: () => SessionModelState | null
  read: () => {
    models: readonly AgentSessionModelOption[]
    current: { readonly effort?: string }
  }
  concreteModelId: () => string | undefined
  currentModel: () => string | undefined
}

/** Matches a saved bare or concrete model ID against a grouped ACP selector row. */
export function resolveGroupedListedSelection(
  options: Pick<
    AcpGroupedModelOptionsSource,
    'dialect' | 'configOptions' | 'sessionModels' | 'read'
  >,
  model: string,
  effort?: string
): { model: string; effort?: string } | null {
  const families = options.dialect.modelVariantFamilies
  const option = acpSelectByCategory(options.configOptions, 'model')
  const models = options.sessionModels()
  if (!families || !option || !models) {
    return null
  }
  const listedIds = new Set(options.read().models.map((entry) => entry.id))
  const choices = acpSelectChoices(option)
  const selectors = new Set(choices.map((choice) => choice.value))
  const grouped = groupedSelectorVariants(selectors, choices, models.availableModels)
  const familySelector = groupedFamilySelector(families, model, option, models)
  if (familySelector && listedIds.has(familySelector)) {
    return { model: familySelector, ...(effort ? { effort } : {}) }
  }
  for (const [selector, variants] of grouped) {
    if (!listedIds.has(selector)) {
      continue
    }
    for (const [level, row] of variants) {
      if (row.modelId === model) {
        return { model: selector, effort: effort ?? level }
      }
    }
  }
  return null
}

/** Concrete running model ID when `model` names it, the selector, or a grouped family/variant. */
export function runningGroupedModelId(
  options: AcpGroupedModelOptionsSource,
  model: string
): string | undefined {
  const concrete = options.concreteModelId()
  const current = options.currentModel()
  if (concrete === model || current === model) {
    return concrete
  }
  const grouped = resolveGroupedListedSelection(options, model)
  if (!grouped || current !== grouped.model) {
    return undefined
  }
  return grouped.effort && options.read().current.effort !== grouped.effort ? undefined : concrete
}

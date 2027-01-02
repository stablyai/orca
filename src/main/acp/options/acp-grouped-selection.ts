import { acpListedModels, acpSelectByCategory } from './acp-select-choices'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { SessionConfigOption, SessionModelState } from '../generated/acp-protocol.generated'
import { groupedFamilySelector } from './acp-option-write-resolution'

/** A saved bare or `:<level>` id as the grouped selector that now lists it, at the pinned effort or its level. */
export function acpGroupedSelection(
  { modelVariantFamilies: families }: Pick<AcpDialect, 'modelVariantFamilies'>,
  configOptions: readonly SessionConfigOption[],
  models: SessionModelState | null,
  value: string,
  pinnedEffort?: string
): { model: string; effort?: string } | null {
  const option = acpSelectByCategory(configOptions, 'model')
  if (
    !families ||
    !option ||
    !models ||
    acpListedModels(option, null).some(({ id }) => id === value)
  ) {
    return null
  }
  const split = families.splitCurrent(value, acpListedModels(null, models))
  const levels = split ? [split.effort] : undefined
  const model = groupedFamilySelector(families, split?.model ?? value, option, models, levels)
  const effort = pinnedEffort ?? split?.effort
  return model ? { model, ...(effort ? { effort } : {}) } : null
}

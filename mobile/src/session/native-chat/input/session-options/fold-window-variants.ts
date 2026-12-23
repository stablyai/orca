import { claudeVersionedFamily } from '../../../../../../src/shared/agent-session/options/model-catalog/legacy-agent-models'
import {
  hasWindowSuffix,
  withoutWindowSuffix
} from '../../../../../../src/shared/agent-session/options/model-catalog/model-id-label'

type ListedModel = { isDefault?: boolean } & (
  | { id: string; value?: undefined }
  | { value: string; id?: undefined }
)

/** Phones fold `Sonnet 5.6 (1M context)` under More models beside a plain `Sonnet 5.6`, so the next families stay in view. */
export function foldWindowVariants<T extends ListedModel>(
  models: readonly T[],
  inUse: readonly (string | undefined)[]
): (T & { legacy?: boolean })[] {
  const ids = new Set(models.map((model) => model.id ?? model.value))
  return models.map((model) => {
    const id = model.id ?? model.value
    const folds =
      hasWindowSuffix(id) &&
      claudeVersionedFamily(id) !== null &&
      ids.has(withoutWindowSuffix(id)) &&
      !model.isDefault &&
      !inUse.includes(id)
    return folds ? { ...model, legacy: true } : model
  })
}

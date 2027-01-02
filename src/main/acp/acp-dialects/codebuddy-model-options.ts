import type {
  ModelInfo,
  SessionConfigOption,
  SessionModelState
} from '../generated/acp-protocol.generated'

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>
type SelectOptions = SelectOption['options']
type SelectChoice = Extract<SelectOptions[number], { value: string }>
type SelectGroup = Extract<SelectOptions[number], { group: string }>

const PAID_MODEL_SUFFIX = '-paid'
const FREE_CREDITS_DESCRIPTION = 'x0.00 credits'
const CREDIT_MULTIPLIER = /x\d+(?:\.\d+)?(?:\s+credits?)?/i

function isModelSelect(option: SessionConfigOption): option is SelectOption {
  return option.type === 'select' && (option.category === 'model' || option.id === 'model')
}

function isSelectGroup(entry: SelectChoice | SelectGroup): entry is SelectGroup {
  return 'group' in entry
}

function isSelectChoice(entry: SelectChoice | SelectGroup): entry is SelectChoice {
  return !isSelectGroup(entry)
}

function choiceIds(options: SelectOptions): string[] {
  const entries: readonly (SelectChoice | SelectGroup)[] = options
  const ids: string[] = []
  for (const entry of entries) {
    if (isSelectGroup(entry)) {
      ids.push(...entry.options.map((choice) => choice.value))
    } else {
      ids.push(entry.value)
    }
  }
  return ids
}

function listedModelIds(
  configOptions: readonly SessionConfigOption[],
  models: SessionModelState | null
): Set<string> {
  const ids = new Set<string>()
  for (const option of configOptions) {
    if (isModelSelect(option)) {
      for (const id of choiceIds(option.options)) {
        ids.add(id)
      }
    }
  }
  for (const model of models?.availableModels ?? []) {
    ids.add(model.modelId)
  }
  return ids
}

/** CodeBuddy pairs a limited-free base model with a `-paid` fallback carrying the base id. */
function promotionModelIds(ids: ReadonlySet<string>): {
  paid: ReadonlySet<string>
  free: ReadonlySet<string>
} {
  const paid = new Set<string>()
  const free = new Set<string>()
  for (const id of ids) {
    if (!id.endsWith(PAID_MODEL_SUFFIX)) {
      continue
    }
    const base = id.slice(0, -PAID_MODEL_SUFFIX.length)
    if (base && ids.has(base)) {
      paid.add(id)
      free.add(base)
    }
  }
  return { paid, free }
}

/** Keeps the multiplier format the picker expects while showing the limited-free price. */
export function codebuddyFreeCreditsDescription(description: string | null | undefined): string {
  const trimmed = description?.trim()
  if (!trimmed) {
    return FREE_CREDITS_DESCRIPTION
  }
  return CREDIT_MULTIPLIER.test(trimmed)
    ? trimmed.replace(CREDIT_MULTIPLIER, FREE_CREDITS_DESCRIPTION)
    : `${trimmed} · ${FREE_CREDITS_DESCRIPTION}`
}

function remapCurrentModel(
  id: string,
  paid: ReadonlySet<string>,
  free: ReadonlySet<string>
): string {
  if (!paid.has(id)) {
    return id
  }
  const base = id.slice(0, -PAID_MODEL_SUFFIX.length)
  return free.has(base) ? base : id
}

function rewriteChoice(choice: SelectChoice, free: ReadonlySet<string>): SelectChoice {
  if (!free.has(choice.value)) {
    return choice
  }
  return { ...choice, description: codebuddyFreeCreditsDescription(choice.description) }
}

function normalizeSelectOptions(
  options: SelectOptions,
  paid: ReadonlySet<string>,
  free: ReadonlySet<string>
): SelectOptions {
  const entries: readonly (SelectChoice | SelectGroup)[] = options
  const groups = entries.filter(isSelectGroup)
  if (groups.length > 0) {
    const normalizedGroups: SelectGroup[] = []
    for (const group of groups) {
      const groupOptions = group.options
        .filter((choice) => !paid.has(choice.value))
        .map((choice) => rewriteChoice(choice, free))
      if (groupOptions.length > 0) {
        normalizedGroups.push({ ...group, options: groupOptions })
      }
    }
    return normalizedGroups
  }
  const normalizedChoices: SelectChoice[] = []
  for (const choice of entries.filter(isSelectChoice)) {
    if (!paid.has(choice.value)) {
      normalizedChoices.push(rewriteChoice(choice, free))
    }
  }
  return normalizedChoices
}

function normalizeModelSelect(
  option: SelectOption,
  paid: ReadonlySet<string>,
  free: ReadonlySet<string>
): SelectOption {
  return {
    ...option,
    currentValue: remapCurrentModel(option.currentValue, paid, free),
    options: normalizeSelectOptions(option.options, paid, free)
  }
}

function normalizeModelInfo(model: ModelInfo, free: ReadonlySet<string>): ModelInfo {
  if (!free.has(model.modelId)) {
    return model
  }
  return {
    ...model,
    description: codebuddyFreeCreditsDescription(model.description)
  }
}

/** Drops CodeBuddy's paid fallback twins and shows limited-free models at 0.00 credits. */
export function normalizeCodebuddyModelState(
  configOptions: SessionConfigOption[],
  models: SessionModelState | null
): { configOptions: SessionConfigOption[]; models: SessionModelState | null } {
  const { paid, free } = promotionModelIds(listedModelIds(configOptions, models))
  if (paid.size === 0) {
    return { configOptions, models }
  }
  return {
    configOptions: configOptions.map((option) =>
      isModelSelect(option) ? normalizeModelSelect(option, paid, free) : option
    ),
    models: models
      ? {
          ...models,
          currentModelId: remapCurrentModel(models.currentModelId, paid, free),
          availableModels: models.availableModels
            .filter((model) => !paid.has(model.modelId))
            .map((model) => normalizeModelInfo(model, free))
        }
      : null
  }
}

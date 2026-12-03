import {
  SessionConfigSelectGroupSchema,
  SessionConfigSelectOptionSchema,
  type SessionConfigOption,
  type SessionConfigSelectOption,
  type SessionModelState
} from '../generated/acp-protocol.generated'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import { isAgentSessionInteractionMode } from '../../../shared/agent-session/options/permissions/agent-session-interaction-mode'

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>

type GroupedSelectChoice = SessionConfigSelectOption & { groupName?: string }

function acpGroupedSelectChoices(option: SelectOption): GroupedSelectChoice[] {
  const choices: GroupedSelectChoice[] = []
  for (const entry of option.options) {
    const group = SessionConfigSelectGroupSchema.safeParse(entry)
    if (group.success) {
      choices.push(
        ...group.data.options.map((choice) => ({ ...choice, groupName: group.data.name }))
      )
      continue
    }
    const choice = SessionConfigSelectOptionSchema.safeParse(entry)
    if (choice.success) {
      choices.push(choice.data)
    }
  }
  return choices
}

export function acpSelectChoices(option: SelectOption): SessionConfigSelectOption[] {
  return acpGroupedSelectChoices(option).map(({ groupName: _groupName, ...choice }) => choice)
}

type ListedModelChoice = { id: string; label: string; description?: string }

function uniqueListedModels<T extends ListedModelChoice>(rows: readonly T[]): T[] {
  const byId = new Map<string, T>()
  for (const row of rows) {
    const existing = byId.get(row.id)
    if (!existing || (!existing.description && row.description)) {
      byId.set(row.id, row)
    }
  }
  return [...byId.values()]
}

function disambiguateGroupedModelLabels(
  choices: readonly GroupedSelectChoice[]
): ListedModelChoice[] {
  const models = uniqueListedModels(
    choices.map((choice) => ({
      id: choice.value,
      label: choice.name,
      ...(choice.description ? { description: choice.description } : {}),
      groupName: choice.groupName
    }))
  )
  const nameCounts = new Map<string, number>()
  for (const { label } of models) {
    nameCounts.set(label, (nameCounts.get(label) ?? 0) + 1)
  }
  return models.map(({ groupName, ...model }) => ({
    ...model,
    label:
      groupName && (nameCounts.get(model.label) ?? 0) > 1
        ? `${model.label} (${groupName})`
        : model.label
  }))
}

/** The model select's choices, or the legacy model list when the agent offers no select. */
export function acpListedModels(
  modelOption: SelectOption | null,
  models: SessionModelState | null
): ListedModelChoice[] {
  if (modelOption) {
    return disambiguateGroupedModelLabels(acpGroupedSelectChoices(modelOption))
  }
  return uniqueListedModels(
    models?.availableModels.map((model) => ({
      id: model.modelId,
      label: model.name,
      ...(model.description ? { description: model.description } : {})
    })) ?? []
  )
}

/** The options with a mode the agent reported apart from them; null when it lists no mode select. */
export function acpWithCurrentMode(
  options: readonly SessionConfigOption[],
  modeId: string
): SessionConfigOption[] | null {
  const isMode = (option: SessionConfigOption): option is SelectOption =>
    option.category === 'mode' && option.type === 'select'
  return options.some(isMode)
    ? options.map((option) => (isMode(option) ? { ...option, currentValue: modeId } : option))
    : null
}

export function acpSelectByCategory(
  options: readonly SessionConfigOption[],
  category: string
): SelectOption | null {
  const option = options.find(
    (entry) => entry.category === category || (category === 'model' && entry.id === 'model')
  )
  return option?.type === 'select' ? option : null
}

/** An agent may list an on/off thinking switch beside its effort levels; effort is the longer menu. */
export function acpEffortOption(options: readonly SessionConfigOption[]): SelectOption | null {
  let effort: SelectOption | null = null
  for (const option of options) {
    if (
      option.category === 'thought_level' &&
      option.type === 'select' &&
      (!effort || acpSelectChoices(option).length > acpSelectChoices(effort).length)
    ) {
      effort = option
    }
  }
  return effort
}

/** The agent's own mode value for Orca's interaction mode, when its mode select offers it. */
export function acpInteractionModeValue(
  interactionModes: AcpDialect['interactionModes'],
  modeOption: SelectOption | null,
  value: string
): string | null {
  const native = isAgentSessionInteractionMode(value) ? interactionModes?.[value] : undefined
  return native &&
    modeOption &&
    acpSelectChoices(modeOption).some((choice) => choice.value === native)
    ? native
    : null
}

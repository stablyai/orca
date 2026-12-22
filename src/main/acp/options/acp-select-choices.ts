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

function uniqueListedModels(rows: readonly ListedModelChoice[]): ListedModelChoice[] {
  const byId = new Map<string, ListedModelChoice>()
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
  const nameCounts = new Map<string, number>()
  for (const choice of choices) {
    nameCounts.set(choice.name, (nameCounts.get(choice.name) ?? 0) + 1)
  }
  return choices.map((choice) => ({
    id: choice.value,
    label:
      choice.groupName && (nameCounts.get(choice.name) ?? 0) > 1
        ? `${choice.name} (${choice.groupName})`
        : choice.name,
    ...(choice.description ? { description: choice.description } : {})
  }))
}

/** The model select's choices, or the legacy model list when the agent offers no select. */
export function acpListedModels(
  modelOption: SelectOption | null,
  models: SessionModelState | null
): ListedModelChoice[] {
  return uniqueListedModels(
    modelOption
      ? disambiguateGroupedModelLabels(acpGroupedSelectChoices(modelOption))
      : (models?.availableModels.map((model) => ({
          id: model.modelId,
          label: model.name,
          ...(model.description ? { description: model.description } : {})
        })) ?? [])
  )
}

/** The options with a mode the agent reported apart from them; null when it lists no mode select. */
export function acpWithCurrentMode(
  options: readonly SessionConfigOption[],
  modeId: string
): SessionConfigOption[] | null {
  const modeOption =
    acpSelectByCategory(options, 'mode') ??
    options.find(
      (option): option is SelectOption => option.type === 'select' && option.id === 'mode'
    )
  return modeOption
    ? options.map((option) =>
        option === modeOption ? { ...option, currentValue: modeId } : option
      )
    : null
}

export function acpSelectByCategory(
  options: readonly SessionConfigOption[],
  category: string
): SelectOption | null {
  const option = options.find((entry) =>
    category === 'model'
      ? entry.type === 'select' && (entry.category === category || entry.id === 'model')
      : entry.type === 'select' && entry.category === category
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

/** Replaces `configOptions` and advances `modeTransitionVersion` whenever mode/permission changes. */
export function acpApplyConfigOptions(
  target: { configOptions: SessionConfigOption[]; modeTransitionVersion: number },
  next: SessionConfigOption[],
  dialect: AcpDialect
): void {
  const permCategory = dialect.permissionConfig?.category ?? 'mode'
  const permDefaultId = dialect.permissionConfig?.defaultId ?? 'mode'
  const sig = (opts: readonly SessionConfigOption[]): string => {
    const mode =
      acpSelectByCategory(opts, 'mode') ??
      opts.find((entry): entry is SelectOption => entry.type === 'select' && entry.id === 'mode') ??
      null
    const perm =
      acpSelectByCategory(opts, permCategory) ??
      opts.find(
        (entry): entry is SelectOption => entry.type === 'select' && entry.id === permDefaultId
      ) ??
      null
    return `${mode?.currentValue ?? ''}\0${perm?.currentValue ?? ''}`
  }
  if (sig(target.configOptions) !== sig(next)) {
    target.modeTransitionVersion += 1
  }
  target.configOptions = next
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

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

/** The options with a mode the agent reported apart from them; null when no select carries it.
 *  `permission` stands in for an uncategorized select whose id is `mode`. */
export function acpWithCurrentMode(
  options: readonly SessionConfigOption[],
  modeId: string,
  permission: SelectOption | null = null
): SessionConfigOption[] | null {
  const isMode = (option: SessionConfigOption): option is SelectOption =>
    option.category === 'mode' && option.type === 'select'
  if (options.some(isMode)) {
    return options.map((option) => (isMode(option) ? { ...option, currentValue: modeId } : option))
  }
  // Under another id the select may be separate from the modes even when both name a `default`.
  return permission?.id === 'mode'
    ? options.map((option) =>
        option === permission ? { ...option, currentValue: modeId } : option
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

/** Resolves the permission selector by category, explicit ID, or unique match on configured values
 *  when an agent omits `category: "mode"` on its permission config option. */
export function acpPermissionSelect(
  options: readonly SessionConfigOption[],
  category: string,
  defaultId: string | undefined,
  values?: Readonly<Partial<Record<string, string>>>
): SelectOption | null {
  const byCategory = acpSelectByCategory(options, category)
  if (byCategory) {
    return byCategory
  }
  if (defaultId) {
    const byId = options.find((entry) => entry.id === defaultId)
    if (byId?.type === 'select') {
      return byId
    }
  }
  if (!values) {
    return null
  }
  const entries = Object.entries(values).filter(
    (entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1].length > 0
  )
  const candidates = options.filter(
    (entry): entry is SelectOption =>
      entry.type === 'select' &&
      entry.category !== 'model' &&
      entry.category !== 'thought_level' &&
      entry.id !== 'model'
  )
  const uniqueMatch = (required: readonly string[]): SelectOption | null => {
    // One value such as `default` could belong to an unrelated selector.
    if (new Set(required).size < 2) {
      return null
    }
    const matched = candidates.filter((option) => {
      const offered = new Set(acpSelectChoices(option).map((choice) => choice.value))
      return required.every((value) => offered.has(value))
    })
    return matched.length === 1 ? matched[0]! : null
  }
  const allValues = entries.map(([, value]) => value)
  const nonAutoValues = entries.filter(([mode]) => mode !== 'auto').map(([, value]) => value)
  return uniqueMatch(allValues) ?? uniqueMatch(nonAutoValues)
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

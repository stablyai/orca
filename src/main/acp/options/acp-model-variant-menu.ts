import { acpEffortOption, acpSelectByCategory, acpSelectChoices } from './acp-select-choices'
import {
  acpConcreteModelId as acpBaseConcreteModelId,
  resolveAcpOptionWrite as resolveBaseAcpOptionWrite,
  type AcpOptionWrite
} from './acp-option-write-resolution'
import type { AcpDialect } from '../acp-dialects/acp-dialect'
import type { AgentSessionModelOption } from '../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentSessionOptionsResult } from '../../../shared/agent-session/options/protocol/agent-session-options-result'
import type { SessionConfigOption, SessionModelState } from '../generated/acp-protocol.generated'

type SelectOption = Extract<SessionConfigOption, { type: 'select' }>

export type AcpVariantRow = {
  id: string
  model: string
  max: boolean
  label: string
  description?: string
  efforts: AgentSessionModelOption['efforts']
}

export type AcpVariantMenu = {
  rows: AcpVariantRow[]
  models: AgentSessionModelOption[]
  current: AgentSessionOptionsResult['current']
}

/** Standard and Max rows a session lists as model variants, with each row's effort levels. */
export function buildAcpVariantMenu(input: {
  modelVariant: NonNullable<AcpDialect['modelVariant']>
  models: SessionModelState
  modelOption: SelectOption | null
  effortOption: SelectOption | null
}): AcpVariantMenu | null {
  const { modelVariant, models: state, modelOption, effortOption } = input
  const modelChoices = modelOption ? acpSelectChoices(modelOption) : []
  const labelByFamily = new Map(modelChoices.map((choice) => [choice.value, choice.name]))
  const descriptionByFamily = new Map(
    modelChoices.flatMap((choice) =>
      choice.description ? [[choice.value, choice.description] as const] : []
    )
  )
  const effortChoices = effortOption ? acpSelectChoices(effortOption) : []
  const effortLabels = new Map(effortChoices.map((choice) => [choice.value, choice.name]))
  const families = new Map<
    string,
    { standard: Set<string>; max: Set<string>; plain: boolean; description?: string }
  >()
  for (const info of state.availableModels) {
    const parsed = modelVariant.parse(info.modelId)
    if (!parsed) {
      continue
    }
    let family = families.get(parsed.model)
    if (!family) {
      family = { standard: new Set(), max: new Set(), plain: false }
      families.set(parsed.model, family)
    }
    family.description ??= info.description ?? undefined
    if (parsed.effort === undefined) {
      family.plain = true
    } else if (parsed.max) {
      family.max.add(parsed.effort)
    } else {
      family.standard.add(parsed.effort)
    }
  }
  if (families.size === 0) {
    return null
  }
  const effortsOf = (values: Set<string>): AgentSessionModelOption['efforts'] =>
    [
      ...effortChoices.map((choice) => choice.value).filter((value) => values.has(value)),
      ...[...values].filter((value) => !effortChoices.some((choice) => choice.value === value))
    ].map((value) => ({ value, label: effortLabels.get(value) ?? value }))
  const rows: AcpVariantRow[] = []
  for (const [model, family] of families) {
    const baseLabel = labelByFamily.get(model) ?? model
    const description = descriptionByFamily.get(model) ?? family.description
    if (family.plain || family.standard.size > 0) {
      rows.push({
        id: model,
        model,
        max: false,
        label: baseLabel,
        ...(description ? { description } : {}),
        efforts: effortsOf(family.standard)
      })
    }
    if (family.max.size > 0) {
      rows.push({
        id: `${model}/max`,
        model,
        max: true,
        label: `${baseLabel} (Max)`,
        ...(description ? { description } : {}),
        efforts: effortsOf(family.max)
      })
    }
  }
  const listedModels: AgentSessionModelOption[] = rows.map((row) => ({
    id: row.id,
    label: row.label,
    ...(row.description ? { description: row.description } : {}),
    isDefault: false,
    efforts: row.efforts
  }))
  const parsed = state.currentModelId ? modelVariant.parse(state.currentModelId) : null
  const current: AgentSessionOptionsResult['current'] = parsed
    ? {
        model: parsed.max ? `${parsed.model}/max` : parsed.model,
        ...(parsed.effort ? { effort: parsed.effort } : {}),
        confirmed: ['model', ...(parsed.effort ? ['effort'] : [])] as const
      }
    : { confirmed: [] }
  return { rows, models: listedModels, current }
}

/** A model/effort pick composed into the session model id the agent accepts. */
export function acpVariantWrite(
  menu: AcpVariantMenu,
  key: string,
  value: string,
  parse: NonNullable<AcpDialect['modelVariant']>['parse'],
  compose: NonNullable<AcpDialect['modelVariant']>['compose']
): { handled: boolean; write: AcpOptionWrite | null } {
  if (key === 'model') {
    const row = menu.rows.find((entry) => entry.id === value)
    if (!row) {
      const parsed = parse(value)
      const variant = parsed
        ? menu.rows.find((entry) => entry.model === parsed.model && entry.max === parsed.max)
        : undefined
      return variant
        ? {
            handled: true,
            write: {
              method: 'model',
              modelId: compose(variant.model, variant.max, parsed?.effort)
            }
          }
        : { handled: true, write: null }
    }
    const effort =
      row.efforts.find((choice) => choice.value === menu.current.effort)?.value ??
      row.efforts[0]?.value
    return {
      handled: true,
      write: { method: 'model', modelId: compose(row.model, row.max, effort) }
    }
  }
  if (key === 'effort') {
    const current = menu.current.model
    const row = current === undefined ? undefined : menu.rows.find((entry) => entry.id === current)
    if (!row || !row.efforts.some((choice) => choice.value === value)) {
      return { handled: true, write: null }
    }
    return {
      handled: true,
      write: { method: 'model', modelId: compose(row.model, row.max, value) }
    }
  }
  return { handled: false, write: null }
}

export function acpVariantOffersEffort(menu: AcpVariantMenu, value: string): boolean {
  const current = menu.current.model
  return (
    current !== undefined &&
    menu.rows
      .find((row) => row.id === current)
      ?.efforts.some((effort) => effort.value === value) === true
  )
}

/** The variant menu's answer to a structured options read or write, without the base option menu. */
export class AcpVariantOptions {
  constructor(
    private readonly menu: AcpVariantMenu,
    private readonly variant: NonNullable<AcpDialect['modelVariant']>
  ) {}

  read(forkSupport: AgentSessionOptionsResult['forkSupport']) {
    return { models: this.menu.models, current: this.menu.current, forkSupport }
  }

  write(key: string, value: string) {
    return acpVariantWrite(this.menu, key, value, this.variant.parse, this.variant.compose)
  }

  offersEffort(value: string): boolean {
    return acpVariantOffersEffort(this.menu, value)
  }

  current(): { model: string | undefined; effort: string | undefined } {
    return { model: this.menu.current.model, effort: this.menu.current.effort }
  }
}

export function buildAcpVariantOptions(input: {
  modelVariant: NonNullable<AcpDialect['modelVariant']>
  models: SessionModelState
  modelOption: SelectOption | null
  effortOption: SelectOption | null
}): AcpVariantOptions | null {
  const menu = buildAcpVariantMenu(input)
  return menu ? new AcpVariantOptions(menu, input.modelVariant) : null
}

/** The variant menu for a session that reports one; plain sessions keep the base menu. */
export function acpVariantOptionsFor(
  dialect: Pick<AcpDialect, 'modelVariant'>,
  configOptions: readonly SessionConfigOption[],
  state: SessionModelState | null
): AcpVariantOptions | null {
  if (!dialect.modelVariant || !state) {
    return null
  }
  return buildAcpVariantOptions({
    modelVariant: dialect.modelVariant,
    models: state,
    modelOption: acpSelectByCategory(configOptions, 'model'),
    effortOption: acpEffortOption(configOptions)
  })
}

/** A model/effort pick goes through the variant menu when the session reports one. */
export function resolveAcpOptionWrite(
  dialect: AcpDialect,
  configOptions: readonly SessionConfigOption[],
  models: SessionModelState | null,
  key: string,
  value: string
): AcpOptionWrite | null {
  const variant = acpVariantOptionsFor(dialect, configOptions, models)
  if (variant) {
    const resolved = variant.write(key, value)
    if (resolved.handled) {
      return resolved.write
    }
  }
  return resolveBaseAcpOptionWrite(dialect, configOptions, models, key, value)
}

/** The concrete id this session runs, using a variant row and effort where one is reported. */
export function acpConcreteModelId(
  model: string | undefined,
  effort: string | undefined,
  state: SessionModelState | null,
  dialect?: Pick<AcpDialect, 'modelVariant' | 'modelVariantFamilies'>,
  configOptions?: readonly SessionConfigOption[]
): string | undefined {
  if (dialect?.modelVariant) {
    return state?.currentModelId ?? model
  }
  return acpBaseConcreteModelId(model, effort, state, dialect, configOptions)
}

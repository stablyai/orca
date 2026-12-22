import { z } from 'zod'
import type { ModelInfo } from '../generated/acp-protocol.generated'
import type {
  AcpAdvertisedEfforts,
  AcpDialect,
  AcpListedModelChoice,
  AcpModelVariantFamilies
} from './acp-dialect'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import {
  MCODE_EFFORT_CHOICES,
  MCODE_MODEL_LABELS,
  MCODE_ON_OFF_EFFORT_CHOICES
} from '../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-mcode'

// A model that can think or not is listed as `<family>#thinking` beside `<family>#none-thinking`.
const THINKING_OFF = 'none-thinking'

/** The id without its `#variant`; mcode splits `provider/model` at its first `/`. */
function mcodeFamily(id: string): string {
  const hash = id.indexOf('#', id.indexOf('/') + 1)
  return hash === -1 ? id : id.slice(0, hash)
}

/** The families a session lists both thinking variants of. */
function thinkingSwitches(models: readonly AcpListedModelChoice[]): ReadonlySet<string> {
  const on = new Set<string>()
  const off = new Set<string>()
  for (const { id } of models) {
    const family = mcodeFamily(id)
    if (id === `${family}#thinking`) {
      on.add(family)
    } else if (id === `${family}#${THINKING_OFF}`) {
      off.add(family)
    }
  }
  return new Set([...on].filter((family) => off.has(family)))
}

/** Whether an id is a thinking switch's own: its family, or one of the pair. Another variant of the family is not. */
function isThinkingSwitch(id: string, switches: ReadonlySet<string>): boolean {
  const family = mcodeFamily(id)
  return (
    switches.has(family) &&
    (id === family || id === `${family}#thinking` || id === `${family}#${THINKING_OFF}`)
  )
}

/** A shipped model's catalog name, or mcode's own; mcode names a MiniMax model without the
 *  `MiniMax` prefix and a thinking row with a `· thinking` suffix. */
function mcodeModelLabel(family: string, name: string): string {
  const model = family.slice(family.indexOf('/') + 1)
  const own = name.replace(/\s*\u00b7\s*thinking$/, '')
  const shipped = Object.hasOwn(MCODE_MODEL_LABELS, model) ? MCODE_MODEL_LABELS[model] : undefined
  return (
    shipped ?? (model.startsWith('MiniMax-') && !own.startsWith('MiniMax') ? `MiniMax ${own}` : own)
  )
}

/** Names the provider of a model that two providers list, so their rows stay apart. */
function nameSharedProviders(models: readonly AcpListedModelChoice[]): AcpListedModelChoice[] {
  const counts = new Map<string, number>()
  for (const { label } of models) {
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  return models.map((model) => {
    const provider = /^[^/]+/.exec(model.id)?.[0].replace(/^custom_provider:/, '')
    return provider && (counts.get(model.label) ?? 0) > 1
      ? { ...model, label: `${model.label} (${provider})` }
      : model
  })
}

const THINKING_EFFORTS: AcpAdvertisedEfforts = {
  efforts: MCODE_ON_OFF_EFFORT_CHOICES,
  defaultEffort: 'on',
  declaredDefaultEffort: 'on'
}

/** A thinking switch's two rows are one model whose effort is whether it thinks. */
const MCODE_MODEL_VARIANT_FAMILIES: AcpModelVariantFamilies = {
  collapseChoices: (models) => {
    const switches = thinkingSwitches(models)
    const collapsed = new Map<string, AcpListedModelChoice>()
    for (const model of models) {
      const family = mcodeFamily(model.id)
      // mcode lists every variant; only the thinking pair is one switch.
      const id = isThinkingSwitch(model.id, switches) ? family : model.id
      // The picker lists model names only.
      if (!collapsed.has(id)) {
        collapsed.set(id, { id, label: mcodeModelLabel(family, model.label) })
      }
    }
    return nameSharedProviders([...collapsed.values()])
  },
  splitCurrent: (modelId, rawModels) => {
    const family = mcodeFamily(modelId)
    if (!thinkingSwitches(rawModels).has(family)) {
      return null
    }
    return modelId === `${family}#thinking`
      ? { model: family, effort: 'on' }
      : modelId === `${family}#${THINKING_OFF}`
        ? { model: family, effort: 'off' }
        : null
  },
  resolveModelId: (family, effort, rawModels, currentRawModel) => {
    const switches = thinkingSwitches(rawModels)
    // Another variant of the family is no switch; its id is written as it is.
    if (family !== mcodeFamily(family) || !switches.has(family)) {
      return null
    }
    if (effort !== undefined) {
      return effort === 'off' || effort === 'on'
        ? `${family}#${effort === 'off' ? THINKING_OFF : 'thinking'}`
        : null
    }
    // A running variant of the switch stays, so picking its row does not drop the switch.
    return currentRawModel && isThinkingSwitch(currentRawModel, switches)
      ? currentRawModel
      : `${family}#thinking`
  },
  efforts: (family, rawModels) =>
    family === mcodeFamily(family) && thinkingSwitches(rawModels).has(family)
      ? THINKING_EFFORTS
      : undefined
}

const modelMetaSchema = lazyZodSchema(() =>
  z.looseObject({
    thinking: z
      .looseObject({
        defaultEffort: z.string().optional(),
        effortOptions: z.array(z.string()).optional()
      })
      .optional()
  })
)

/** The efforts mcode advertises for a model under `_meta["minimax-code/model"]`. */
function mcodeModelEfforts(model: ModelInfo): AcpAdvertisedEfforts {
  const meta = modelMetaSchema.safeParse(model._meta?.['minimax-code/model'])
  const thinking = meta.success ? meta.data.thinking : undefined
  const levels = thinking?.effortOptions ?? []
  if (levels.length === 0) {
    return { efforts: [], declaredDefaultEffort: null }
  }
  // mcode falls back to the middle level when its configured default is not one of them.
  const defaultEffort =
    thinking?.defaultEffort && levels.includes(thinking.defaultEffort)
      ? thinking.defaultEffort
      : levels[Math.floor(levels.length / 2)]!
  return {
    efforts: levels.map((level) => ({
      value: level,
      label:
        MCODE_EFFORT_CHOICES.find((choice) => choice.value === level)?.label ??
        `${level.charAt(0).toUpperCase()}${level.slice(1)}`
    })),
    defaultEffort,
    declaredDefaultEffort: defaultEffort
  }
}

export const MCODE_DIALECT: AcpDialect = {
  permissionConfig: { category: '_permission', defaultId: 'permissionMode' },
  // Without forms, mcode degrades questionnaires to single-select permission prompts.
  clientCapabilities: { elicitation: { form: {} } },
  compactCommand: '/compact',
  modelEfforts: mcodeModelEfforts,
  modelVariantFamilies: MCODE_MODEL_VARIANT_FAMILIES
}

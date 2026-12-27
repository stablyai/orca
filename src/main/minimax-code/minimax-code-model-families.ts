import type {
  AcpAdvertisedEfforts,
  AcpListedModelChoice,
  AcpModelVariantFamilies
} from '../acp/acp-dialects/acp-dialect'

// A model that can think or not is listed as `<family>#thinking` beside `<family>#none-thinking`.
const THINKING_OFF = 'none-thinking'

/** The models mcode ships built in, named as mcode's own picker does; a session lists each as `minimax/<model>`. */
const SHIPPED_MODEL_LABELS: Readonly<Record<string, string>> = {
  'MiniMax-M4': 'MiniMax M4',
  'MiniMax-M3.1-Flash': 'MiniMax M3.1 Flash',
  'MiniMax-M3': 'MiniMax M3'
}

/** A thinking switch's two rows are one model whose effort is whether it thinks. */
const THINKING_EFFORTS: AcpAdvertisedEfforts = {
  efforts: [
    { value: 'off', label: 'Off' },
    { value: 'on', label: 'On' }
  ],
  defaultEffort: 'on',
  declaredDefaultEffort: 'on'
}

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
 *  `MiniMax` prefix and a thinking row with a `· thinking` suffix. Another variant keeps its own
 *  row, so its suffix stays to tell it from the switch. */
function mcodeModelLabel(family: string, name: string): string {
  const model = family.slice(family.indexOf('/') + 1)
  const [own = name, variant] = name.split(/\s*\u00b7\s*/)
  const base = Object.hasOwn(SHIPPED_MODEL_LABELS, model)
    ? SHIPPED_MODEL_LABELS[model]
    : model.startsWith('MiniMax-') && !own.startsWith('MiniMax')
      ? `MiniMax ${own}`
      : own
  return variant && variant !== 'thinking' ? `${base} · ${variant}` : base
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

export const MINIMAX_CODE_MODEL_VARIANT_FAMILIES: AcpModelVariantFamilies = {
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
    // A running variant of the same switch stays, so picking its row does not drop the switch;
    // another family's switch is no switch of this row, so it starts on its own default.
    return currentRawModel &&
      mcodeFamily(currentRawModel) === family &&
      isThinkingSwitch(currentRawModel, switches)
      ? currentRawModel
      : `${family}#thinking`
  },
  efforts: (family, rawModels) =>
    family === mcodeFamily(family) && thinkingSwitches(rawModels).has(family)
      ? THINKING_EFFORTS
      : undefined
}

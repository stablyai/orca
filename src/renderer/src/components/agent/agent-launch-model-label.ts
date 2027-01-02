import { isPiModelOptionId } from '#shared/agent-session/options/catalog-providers/agent-session-option-catalog-pi'
import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import { getAgentSessionOptionLaunchCatalog } from '#shared/agent-session/options/agent-session-option-catalog'

/** A model's name as the agent's catalog lists it, else its id. */
export function launchModelLabel(agent: string, model: string | undefined): string | undefined {
  return (
    getAgentSessionOptionLaunchCatalog(agent)?.models.find((entry) => entry.id === model)?.label ??
    model
  )
}

type NamedModel = { id: string; label: string; detail?: string }

// Cache the full catalog between keystrokes, even when search hides the other provider.
const ambiguousPiModels = new WeakMap<readonly NamedModel[], ReadonlySet<string>>()
const piNameKey = (label: string) => `name:${label.trim().replace(/\s+/gu, ' ')}`
const piModelKey = (id: string) => `id:${id.slice(id.indexOf('/') + 1)}`

function ambiguousPiKeys(models: readonly NamedModel[]): ReadonlySet<string> {
  const first = new Map<string, string>()
  const shared = new Set<string>()
  for (const { id, label } of models) {
    if (!isPiModelOptionId(id)) {
      continue
    }
    // Pi can give the same model two names, or give different models the same name.
    for (const key of [piNameKey(label), piModelKey(id)]) {
      const other = first.get(key)
      if (other && other !== id) {
        shared.add(key)
      } else {
        first.set(key, id)
      }
    }
  }
  return shared
}

export function piModelProviderDetail(
  entry: AgentPickerEntry,
  model: NamedModel
): string | undefined {
  if (entry.agent !== 'pi' || entry.catalog.origin === 'unknown' || !isPiModelOptionId(model.id)) {
    return undefined
  }
  // The listing's own detail names a row's channel and credit pool, shared name or not.
  if (model.detail) {
    return model.detail
  }
  // A row named by its id gains nothing from repeating part of it.
  if (model.label.trim() === model.id) {
    return undefined
  }
  const { models } = entry.catalog
  let shared = ambiguousPiModels.get(models)
  if (!shared) {
    shared = ambiguousPiKeys(models)
    ambiguousPiModels.set(models, shared)
  }
  if (shared.has(piNameKey(model.label))) {
    return model.id
  }
  if (shared.has(piModelKey(model.id))) {
    return model.id.slice(0, model.id.indexOf('/'))
  }
  return undefined
}

/** A listed name split from the provider some agents put before it ("Amazon Bedrock / Pixtral"). */
export function pickerModelName(
  entry: AgentPickerEntry,
  model: NamedModel
): { name: string; provider?: string } {
  const at = model.id.includes('/') ? model.label.indexOf(' / ') : -1
  return at > 0
    ? { name: model.label.slice(at + 3), provider: model.label.slice(0, at) }
    : { name: model.label, provider: piModelProviderDetail(entry, model) }
}

/** What tells a row apart, each part once: OpenCode is both an agent and a provider. */
export const rowDetail = (...parts: (string | undefined)[]): string | undefined =>
  [...new Set(parts.filter(Boolean))].join(' · ') || undefined

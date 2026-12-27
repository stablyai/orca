import type { AgentPickerEntry } from '#shared/agent-launch/picker/agent-launch-picker'
import { getAgentSessionOptionLaunchCatalog } from '../../../../shared/agent-session/options/agent-session-option-catalog'

/** A model's name as the agent's catalog lists it, else its id. */
export function launchModelLabel(agent: string, model: string | undefined): string | undefined {
  return (
    getAgentSessionOptionLaunchCatalog(agent)?.models.find((entry) => entry.id === model)?.label ??
    model
  )
}

// Search keeps the catalog between keystrokes, but a filtered result can lose its sibling route.
const sharedPiIds = new WeakMap<readonly { id: string }[], ReadonlySet<string>>()

/** Pi names the same model differently across providers. Only the first slash separates its route. */
export function piModelProviderDetail(
  entry: AgentPickerEntry,
  model: { id: string; label: string }
): string | undefined {
  if (entry.agent !== 'pi' || entry.catalog.origin === 'unknown' || model.label === model.id) {
    return undefined
  }
  const { models } = entry.catalog
  let shared = sharedPiIds.get(models)
  if (!shared) {
    const firstRoute = new Map<string, string>()
    const duplicates = new Set<string>()
    for (const { id } of models) {
      const slash = id.indexOf('/')
      if (slash <= 0 || slash === id.length - 1) {
        continue
      }
      const name = id.slice(slash + 1)
      const previous = firstRoute.get(name)
      if (previous && previous !== id) {
        duplicates.add(name)
      }
      firstRoute.set(name, id)
    }
    shared = duplicates
    sharedPiIds.set(models, shared)
  }
  const slash = model.id.indexOf('/')
  return slash > 0 && shared.has(model.id.slice(slash + 1)) ? model.id.slice(0, slash) : undefined
}

import type { EndpointProfileAgent } from '#shared/endpoint-profiles/endpoint-profile-types'
import type {
  AgentModelCatalogProbe,
  AgentModelCatalogProgress,
  AgentModelCatalogResolvedProbe
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-discovery'
import type { AgentModelCatalogSuccess } from '../../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import type {
  endpointProfileModelRows,
  EndpointProfilePicker,
  selectedEndpointProfilePicker
} from '../../../endpoint-profiles/endpoint-profile-model-picker'

type Settings = Parameters<typeof selectedEndpointProfilePicker>[1]

const loadPicker = () => import('../../../endpoint-profiles/endpoint-profile-model-picker')

/** `probe` for an agent that can run on an endpoint profile: while one is selected, every listing
 *  (and every published step of one) offers the profile's models, keyed on them. */
export function endpointProfileModelCatalogProbe(
  probe: AgentModelCatalogProbe,
  agent: EndpointProfileAgent,
  settings: () => Settings
): AgentModelCatalogProbe {
  const selected = async () => {
    const picker = await loadPicker()
    return { picker: await picker.selectedEndpointProfilePicker(agent, settings()), ...picker }
  }
  const onProfile = async (
    resolving: Promise<AgentModelCatalogResolvedProbe>
  ): Promise<AgentModelCatalogResolvedProbe> => {
    const [resolved, { picker, endpointProfileListingStamp }] = await Promise.all([
      resolving,
      selected()
    ])
    if (!picker) {
      return resolved
    }
    const apply = await listingOnProfile(agent, picker)
    return {
      ...resolved,
      inputStamp: endpointProfileListingStamp(resolved.inputStamp, picker),
      alternateInputStamp: endpointProfileListingStamp(resolved.alternateInputStamp, picker),
      // The endpoint serves only its own models, never the ones this CLI can run elsewhere.
      withPublished: picker.models.length > 0 ? undefined : resolved.withPublished,
      run: async (signal, operation, selectedModels, publish) =>
        apply(await resolved.run(signal, operation, selectedModels, publishing(publish, apply)))
    }
  }
  const wrapped: AgentModelCatalogProbe = async (home, options) => {
    const { picker } = await selected()
    if (!picker) {
      return probe(home, options)
    }
    const apply = await listingOnProfile(agent, picker)
    return apply(await probe(home, { ...options, publish: publishing(options?.publish, apply) }))
  }
  if (probe.resolve) {
    const resolve = probe.resolve
    wrapped.resolve = (...args) => onProfile(resolve(...args))
  }
  if (probe.resolveLegacy) {
    const resolveLegacy = probe.resolveLegacy
    wrapped.resolveLegacy = (...args) => onProfile(resolveLegacy(...args))
  }
  return wrapped
}

async function listingOnProfile(
  agent: EndpointProfileAgent,
  picker: EndpointProfilePicker
): Promise<(listing: AgentModelCatalogSuccess) => AgentModelCatalogSuccess> {
  const { endpointProfileModelRows } = await loadPicker()
  return (listing) => withEndpointProfileModels(listing, agent, picker, endpointProfileModelRows)
}

function publishing(
  publish: AgentModelCatalogProgress | undefined,
  apply: (listing: AgentModelCatalogSuccess) => AgentModelCatalogSuccess
): AgentModelCatalogProgress | undefined {
  if (!publish) {
    return undefined
  }
  const { defer } = publish
  return Object.assign(
    (success: AgentModelCatalogSuccess, accountKnown?: boolean) =>
      publish(apply(success), accountKnown),
    publish,
    defer
      ? {
          defer: (read: () => AgentModelCatalogSuccess, known: (model: string) => boolean) =>
            defer(() => apply(read()), known)
        }
      : {}
  )
}

/** A listing on a profile: its models are all the endpoint serves. */
export function withEndpointProfileModels(
  listing: AgentModelCatalogSuccess,
  agent: EndpointProfileAgent,
  picker: EndpointProfilePicker,
  rows: typeof endpointProfileModelRows
): AgentModelCatalogSuccess {
  if (picker.models.length === 0) {
    return listing
  }
  const { unavailable: _unavailable, fastModeSupport: _fast, ...rest } = listing
  return {
    ...rest,
    models: rows(listing.models, agent, picker),
    complete: true
  }
}

import { createHash } from 'node:crypto'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  ENDPOINT_PROFILE_PROVIDER_ID,
  endpointProfileSupportsAgent,
  type EndpointProfile,
  type EndpointProfileAgent
} from '../../shared/endpoint-profiles/endpoint-profile-types'
import type { AgentModelCatalogSuccess } from '../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { readEndpointProfileSessionBinding } from './endpoint-profile-session-binding'
import { readEndpointProfiles } from './endpoint-profile-store'

/** What a chat's model picker offers for a profile; never holds the key. */
export type EndpointProfilePicker = { id: string; models: readonly string[]; defaultModel?: string }

export function endpointProfilePicker(profile: EndpointProfile): EndpointProfilePicker {
  const model = profile.defaultModel?.trim()
  return { id: profile.id, models: profile.models ?? [], defaultModel: model || undefined }
}

/** Claude Code takes the endpoint's id as is; Qwen Code and Pi know it under the profile's provider. */
export function endpointProfileModelId(agent: EndpointProfileAgent, model: string): string {
  return agent === 'claude' ? model : `${ENDPOINT_PROFILE_PROVIDER_ID}/${model}`
}

/** The profile's models in the agent's ids, keeping what the agent reported about each, so a
 *  gateway never offers the agent's own aliases or other providers. `keep` stays listed (the
 *  model the chat runs now). A profile with no known models leaves the rows as they are. */
export function endpointProfileModelRows(
  rows: readonly AgentSessionModelOption[],
  agent: EndpointProfileAgent,
  picker: EndpointProfilePicker,
  keep?: string
): AgentSessionModelOption[] {
  if (picker.models.length === 0) {
    return [...rows]
  }
  const chosen = picker.defaultModel ?? picker.models[0]
  const reported = new Map(rows.map((row) => [row.id, row]))
  const offered = [...new Set([chosen, ...picker.models])].map((model) => {
    const id = endpointProfileModelId(agent, model)
    return {
      ...(reported.get(id) ?? { id, label: model, efforts: [] }),
      isDefault: model === chosen
    }
  })
  const current = keep === undefined ? undefined : reported.get(keep)
  return current && !offered.some((row) => row.id === keep) ? [...offered, current] : offered
}

/** A listing on a profile: its models are all the endpoint serves. */
export function withEndpointProfileModels(
  listing: AgentModelCatalogSuccess,
  agent: EndpointProfileAgent,
  picker: EndpointProfilePicker
): AgentModelCatalogSuccess {
  if (picker.models.length === 0) {
    return listing
  }
  const { unavailable: _unavailable, fastModeSupport: _fast, ...rest } = listing
  return {
    ...rest,
    models: endpointProfileModelRows(listing.models, agent, picker),
    complete: true
  }
}

/** Another profile, model list or default is another listing. */
export function endpointProfileListingStamp(
  stamp: string | undefined,
  picker: EndpointProfilePicker | undefined
): string | undefined {
  if (!stamp || !picker) {
    return stamp
  }
  return createHash('sha256')
    .update(JSON.stringify([stamp, picker.id, picker.models, picker.defaultModel ?? null]))
    .digest('hex')
}

/** The profile a launched chat runs on, as its first launch bound it; undefined for a chat on the
 *  agent's own configuration, one not launched yet, or an unattended one the profile is closed to. */
export async function chatEndpointProfilePicker(
  agent: EndpointProfileAgent,
  sessionId: string
): Promise<EndpointProfilePicker | undefined> {
  try {
    const binding = await readEndpointProfileSessionBinding(sessionId)
    if (!binding?.profileId) {
      return undefined
    }
    const profile = (await readEndpointProfiles()).find(
      (candidate) => candidate.id === binding.profileId
    )
    if (
      !profile ||
      !endpointProfileSupportsAgent(profile, agent) ||
      (binding.unattended && profile.allowAutomations !== true)
    ) {
      return undefined
    }
    return endpointProfilePicker(profile)
  } catch {
    return undefined
  }
}

/** The profile a new chat of `agent` would bind at its first launch: the agent's selection. */
export async function selectedEndpointProfilePicker(
  agent: EndpointProfileAgent,
  settings: { activeEndpointProfileIds?: Partial<Record<EndpointProfileAgent, string>> } | undefined
): Promise<EndpointProfilePicker | undefined> {
  const id = settings?.activeEndpointProfileIds?.[agent]
  if (!id) {
    return undefined
  }
  try {
    const profile = (await readEndpointProfiles()).find((candidate) => candidate.id === id)
    return profile && endpointProfileSupportsAgent(profile, agent)
      ? endpointProfilePicker(profile)
      : undefined
  } catch {
    return undefined
  }
}

/** A chat's options on the profile it is bound to: the picker lists that profile's models, all
 *  verified by its test, plus the model the chat runs now. */
export function chatOptionsOnEndpointProfile<
  T extends {
    models: AgentSessionModelOption[]
    listedModelIds?: string[]
    current: { model?: string }
  }
>(options: T, agent: EndpointProfileAgent, picker: EndpointProfilePicker): T {
  if (picker.models.length === 0) {
    return options
  }
  const models = endpointProfileModelRows(options.models, agent, picker, options.current.model)
  const listedModelIds = picker.models.map((model) => endpointProfileModelId(agent, model))
  return { ...options, models, listedModelIds }
}

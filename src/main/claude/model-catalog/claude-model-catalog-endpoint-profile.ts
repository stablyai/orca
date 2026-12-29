import { createHash } from 'node:crypto'
import type { AgentSessionAccountKind } from '../../../shared/agent-session/failures/agent-session-availability'
import { readClaudeCatalogObservation } from './claude-model-catalog-observation'
import type { AgentModelCatalogSuccess } from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'

/** The endpoint profile a Claude listing runs on: the env the CLI is launched with, and what the picker offers. */
export type ClaudeCatalogEndpointProfile = {
  id: string
  env: Record<string, string>
  models: readonly string[]
  defaultModel?: string
}

/** A different profile, model list or default is a different listing. */
export function endpointCatalogInputStamp(
  stamp: string | undefined,
  endpoint: ClaudeCatalogEndpointProfile | undefined
): string | undefined {
  if (!stamp || !endpoint) {
    return stamp
  }
  return createHash('sha256')
    .update(JSON.stringify([stamp, endpoint.id, endpoint.models, endpoint.defaultModel ?? null]))
    .digest('hex')
}

/** A third-party endpoint serves its own models, so the picker offers the profile's tested ones instead of Anthropic's aliases. A profile with no tested models keeps the CLI's listing. */
export function withEndpointProfileModels(
  observation: AgentModelCatalogSuccess,
  endpoint: ClaudeCatalogEndpointProfile | undefined
): AgentModelCatalogSuccess {
  if (!endpoint || endpoint.models.length === 0) {
    return observation
  }
  const chosen = endpoint.defaultModel ?? endpoint.models[0]
  const models = endpoint.models.includes(chosen)
    ? [...endpoint.models]
    : [chosen, ...endpoint.models]
  const { unavailable: _unavailable, fastModeSupport: _fast, ...rest } = observation
  return {
    ...rest,
    models: models.map((id) => ({ id, label: id, isDefault: id === chosen, efforts: [] })),
    // The profile's models are all the endpoint serves.
    complete: true
  }
}

/** Reads what the CLI reported, with the endpoint profile's models offered in its place. */
export function endpointCatalogReader(
  env: Readonly<Record<string, string>>,
  account: AgentSessionAccountKind,
  endpoint: ClaudeCatalogEndpointProfile | undefined
): (
  replies: ReadonlyMap<string, unknown>,
  ultracodeAtAnyLevel: boolean
) => AgentModelCatalogSuccess {
  return (replies, ultracodeAtAnyLevel) =>
    withEndpointProfileModels(
      readClaudeCatalogObservation(replies, env, account, ultracodeAtAnyLevel),
      endpoint
    )
}

import { readAcpForkSupport } from '../../../acp/capabilities/acp-fork-support'
import type { StructuredAgentRegistry } from '../providers/structured-agent-registry'
// Include unlisted current models without inferred capabilities, for both live and resting reads.

import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentSessionOptionsResult } from '../../../../shared/agent-session/options/protocol/agent-session-options-result'
import { unlistedModelLabel } from '../../../../shared/agent-session/options/model-catalog/model-id-label'
import type { AgentModelCatalogLiveListing } from '../../agent-model-catalog/agent-model-catalog-entry'

export type StructuredAgentSessionOptionProjection = {
  models: readonly AgentSessionModelOption[]
  options: Readonly<Record<string, string>>
}

export type StructuredAgentSessionLiveOptions = AgentSessionOptionsResult & {
  /** Child/request-scoped actual or raw future intent; never serialized as a callback. */
  projectCurrent?: (saved: Readonly<Record<string, string>>) => AgentSessionOptionsResult['current']
  catalogListing?: AgentModelCatalogLiveListing
  /** The running CLI cannot change effort mid-chat, whatever its catalog lists. */
  effortFixed?: true
}

export type StructuredAgentSessionRestingOptions = Pick<
  AgentSessionOptionsResult,
  'models' | 'listedModelIds' | 'fastModeSupport' | 'current'
> & {
  inventory: AgentSessionModelCatalogResult
  fallback: AgentSessionOptionsResult['models']
}

export function structuredAgentSessionOptionModels<TModel extends AgentSessionModelOption>(
  agent: string,
  catalog: readonly TModel[],
  current: string | undefined,
  row: (unlisted: AgentSessionModelOption) => TModel
): TModel[] {
  const models = [...catalog]
  if (current && !models.some((entry) => entry.id === current)) {
    models.push(
      row({
        id: current,
        label: unlistedModelLabel(agent, current),
        description: current,
        isDefault: false,
        efforts: [],
        effortsKnown: false
      })
    )
  }
  return models
}

/** Use seeds only for unknown listings; installed rows are authoritative. */
export function structuredAgentSessionCapabilityView(
  agent: string,
  installed:
    | {
        models: readonly AgentSessionModelOption[]
        fastModeSupport?: AgentSessionOptionsResult['fastModeSupport']
      }
    | { origin: 'unknown' },
  current: string | undefined,
  fallback: readonly AgentSessionModelOption[] = [],
  restriction?: AgentSessionOptionsResult['fastModeSupport']
) {
  const inventory = 'models' in installed ? installed : { models: fallback }
  const models = structuredAgentSessionOptionModels(agent, inventory.models, current, (row) => row)
  const support = models.find((row) => row.id === current)?.supportsFastMode
  return {
    models,
    fastModeSupport:
      restriction ??
      (support !== undefined
        ? { supported: support, ...(support ? {} : { reason: 'model-not-supported' as const }) }
        : inventory.fastModeSupport),
    listedServiceTiers: inventory.models.flatMap(
      (row) => row.serviceTiers?.map((tier) => tier.value) ?? []
    )
  }
}

export function confirmedCurrentOptions(
  current: AgentSessionOptionsResult['current'],
  reported: AgentSessionOptionsResult['current'],
  confirmed = reported.confirmed
): AgentSessionOptionsResult['current']['confirmed'] {
  return confirmed?.filter((key) =>
    key === 'model' || key === 'effort' || key === 'fastMode' || key === 'serviceTier'
      ? current[key] === reported[key]
      : false
  )
}

export function structuredAgentSessionForkSupport(
  agent: string,
  capabilities: ReturnType<StructuredAgentRegistry['capabilities']>,
  live: AgentSessionOptionsResult['forkSupport']
): AgentSessionOptionsResult['forkSupport'] {
  return capabilities?.fork === 'checkpoint' ||
    capabilities?.fork === 'portable' ||
    capabilities?.portableFork
    ? 'supported'
    : capabilities?.fork === 'tip'
      ? (live ?? readAcpForkSupport(agent))
      : 'unsupported'
}

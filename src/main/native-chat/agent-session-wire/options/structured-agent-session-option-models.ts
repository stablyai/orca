// Include unlisted current models without inferred capabilities, for both live and resting reads.

import type { AgentSessionModelCatalogResult } from '../../../../shared/agent-session/agent-session-wire'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  AGENT_SESSION_ACCEPTED_INPUT_KEYS,
  type AgentSessionAcceptedInputSources,
  type AgentSessionOptionsResult
} from '../../../../shared/agent-session/options/protocol/agent-session-options-result'
import { unlistedModelLabel } from '../../../../shared/agent-session/options/model-catalog/model-id-label'
import { listedModelDescribing } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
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
    key === 'model' ||
    key === 'effort' ||
    key === 'ultracode' ||
    key === 'fastMode' ||
    key === 'serviceTier'
      ? current[key] === reported[key]
      : false
  )
}

export function withoutStructuredAgentSessionEffortControls({
  effortsKnown: _unknown,
  chatEfforts: _chatEfforts,
  supportsUltracode: _ultracode,
  ...row
}: AgentSessionModelOption): AgentSessionModelOption {
  return { ...row, efforts: [] }
}

export function structuredAgentSessionCurrentUltracode(
  agent: string,
  model: string | undefined,
  { inventory, fallback }: StructuredAgentSessionRestingOptions,
  value: boolean | undefined
): boolean | undefined {
  const models = inventory.origin === 'unknown' ? fallback : inventory.models
  return agent === 'claude' &&
    model &&
    listedModelDescribing(models, undefined, model)?.supportsUltracode === true
    ? value
    : undefined
}

export function structuredAgentSessionInputMetadata({
  current,
  reported,
  selected,
  saved,
  displayDefault
}: {
  current: AgentSessionOptionsResult['current']
  reported: AgentSessionOptionsResult['current']
  selected: AgentSessionOptionsResult['current']
  saved: Readonly<Record<string, string>>
  displayDefault: string | undefined
}): Pick<AgentSessionOptionsResult['current'], 'acceptedInputSources' | 'defaulted'> {
  // Unsaved defaults are shown while the agent's own config decides what runs.
  const defaultedBy = (key: 'model' | 'effort') =>
    key === 'model' && !reported.model
      ? displayDefault !== undefined || selected.defaulted?.includes(key) === true
      : reported.defaulted?.includes(key) === true
  const defaulted = (['model', 'effort'] as const).filter(
    (key) => saved[key] === undefined && defaultedBy(key)
  )
  const acceptedInputSources: AgentSessionAcceptedInputSources = {}
  for (const key of AGENT_SESSION_ACCEPTED_INPUT_KEYS) {
    if (current[key] !== undefined && saved[key] !== undefined) {
      acceptedInputSources[key] = 'saved'
    }
  }
  if (saved.fastMode === undefined && selected.fastMode === false) {
    acceptedInputSources.fastMode = 'policy'
  }
  return { acceptedInputSources, defaulted }
}

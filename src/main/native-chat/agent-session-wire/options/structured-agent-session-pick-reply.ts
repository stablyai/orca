import { structuredAgentSessionCapabilityView } from './structured-agent-session-option-models'
import { savedEffectiveServiceTier } from '../../../../shared/agent-session/options/reconciliation/structured-agent-session-effective-tier'
import type { AgentModelCatalogService } from '../../agent-model-catalog/agent-model-catalog-service-contract'
import { claudeModelAlias } from '../../../../shared/agent-session/options/model-catalog/claude-model-list-probe'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'

/** Read saved folder-scoped models without discovery; use workspacePath before record creation. */
export async function savedAgentSessionCatalogModels(
  deps: { modelCatalog?: Partial<Pick<AgentModelCatalogService, 'read' | 'prepareSaved'>> },
  provider: string,
  sessionId?: string,
  workspacePath?: string | null,
  verifiedOnly = true
): Promise<readonly AgentSessionModelOption[] | undefined> {
  const scope = workspacePath === undefined ? {} : { workspacePath }
  const params = { agent: provider, savedOnly: true, verifiedOnly, ...scope }
  const mc = deps.modelCatalog
  const req = sessionId
    ? mc?.read?.({ ...params, sessionId })
    : mc?.prepareSaved
      ? mc.prepareSaved(params)
      : mc?.read?.(params)
  const listing = await req?.catch(() => null)
  return listing && listing.origin !== 'unknown'
    ? structuredAgentSessionCapabilityView(provider, listing, undefined).models
    : undefined
}

export async function canonicalStructuredSessionModel(
  deps: { modelCatalog?: Partial<Pick<AgentModelCatalogService, 'read'>> },
  provider: string,
  model: string,
  scope: { sessionId?: string; workspacePath?: string }
): Promise<string> {
  if (!claudeModelAlias(provider, model)) {
    return model
  }
  const listing = deps.modelCatalog?.read
    ? await deps.modelCatalog
        .read({ agent: provider, ...scope, savedOnly: true, verifiedOnly: true })
        .catch(() => null)
    : null
  const row =
    listing?.origin !== 'unknown'
      ? listing?.models.find((entry) => entry.id.toLowerCase() === model.toLowerCase())
      : undefined
  return row?.resolvedModel ?? model
}

/** Report effective model tier while retaining the stored pick itself. */
export function structuredAgentSessionPickReply(
  options: Readonly<Record<string, string>>,
  models: readonly AgentSessionModelOption[] | undefined
): Record<string, string> {
  const serviceTier = savedEffectiveServiceTier(options, models ?? []) ?? options.serviceTier
  return serviceTier ? { ...options, serviceTier } : { ...options }
}

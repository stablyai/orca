import { structuredAgentSessionCapabilityView } from './structured-agent-session-option-models'
import { savedEffectiveServiceTier } from '../../../../shared/agent-session/options/reconciliation/structured-agent-session-effective-tier'
import { savedEffectiveCyberAccessProgram } from '../../../../shared/agent-session/options/reconciliation/structured-agent-session-effective-cyber-access-program'
import type { AgentModelCatalogService } from '../../agent-model-catalog/agent-model-catalog-service-contract'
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

/** Report effective model tier while retaining the stored pick itself. */
export function structuredAgentSessionPickReply(
  options: Readonly<Record<string, string>>,
  models: readonly AgentSessionModelOption[] | undefined
): Record<string, string> {
  const serviceTier = savedEffectiveServiceTier(options, models ?? []) ?? options.serviceTier
  const cyberAccessProgram =
    savedEffectiveCyberAccessProgram(options, models ?? []) ?? options.cyberAccessProgram
  return {
    ...options,
    ...(serviceTier ? { serviceTier } : {}),
    ...(cyberAccessProgram ? { cyberAccessProgram } : {})
  }
}

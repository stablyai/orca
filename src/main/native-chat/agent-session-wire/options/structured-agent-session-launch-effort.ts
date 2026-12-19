import { CURSOR_CHAT_EFFORT_IDS } from '../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-gemini-cursor'
import { agentSessionEffortLevels } from '../../../../shared/agent-session/options/model-catalog/agent-session-effort-levels'
import { finishedListingIds } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-listing-verified-ids'
import { listedModelDescribing } from '../../../../shared/agent-session/options/model-catalog/structured-agent-session-listed-model'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentModelCatalogService } from '../../agent-model-catalog/agent-model-catalog-service-contract'
import type { StructuredAgentDefinition } from '../providers/structured-agent-definition'

async function targetEffortLevels(
  catalogService: Partial<Pick<AgentModelCatalogService, 'read'>> | undefined,
  record: AgentSessionRecord,
  rules: StructuredAgentDefinition['restingOptions'],
  model: string | undefined
) {
  const catalog = catalogService?.read
    ? await catalogService
        .read({
          agent: record.provider,
          sessionId: record.sessionId,
          savedOnly: true,
          verifiedOnly: true,
          inSessionWorkspace: true
        })
        .catch(() => undefined)
    : undefined
  if (catalog && catalog.origin !== 'unknown') {
    const ids = finishedListingIds(catalog)
    if (ids) {
      const target = model
        ? (rules.listedSelection?.({ model }, catalog.models)?.model ?? model)
        : catalog.listingNamesConfiguredModel
          ? catalog.models.find((row) => row.isDefault)?.id
          : undefined
      return agentSessionEffortLevels(
        target ? listedModelDescribing(catalog.models, ids, target) : undefined
      )
    }
  }
  return agentSessionEffortLevels(
    model ? listedModelDescribing(rules.fallbackModels() ?? [], undefined, model) : undefined
  )
}

export async function reconcileBotLaunchEffort(
  catalog: Partial<Pick<AgentModelCatalogService, 'read'>> | undefined,
  record: AgentSessionRecord,
  rules: StructuredAgentDefinition['restingOptions'],
  model: string | undefined,
  override: string | undefined,
  configured: string | undefined
): Promise<{ effort?: string; clearEffortOverride?: true }> {
  // Without a verified effort for the new target, let the provider pick its default.
  const levels = await targetEffortLevels(catalog, record, rules, model)
  const supports = (candidate: string | undefined) => {
    if (!candidate || !levels) {
      return false
    }
    const alias = record.provider === 'cursor' ? CURSOR_CHAT_EFFORT_IDS.get(candidate) : undefined
    return levels.has(candidate) || (alias !== undefined && levels.has(alias))
  }
  return supports(override)
    ? { effort: override }
    : {
        effort: supports(configured) ? configured : undefined,
        clearEffortOverride: override === undefined ? undefined : true
      }
}

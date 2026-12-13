import type { CommitMessageModel } from '../../../../shared/source-control/ai/generation/commit-message-agent-spec'
import { getAgentModelProbeSpec } from '../../../../shared/agent-session/options/model-catalog/agent-model-probe-spec'
import type { AgentSessionModelOption } from '../../../../shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentModelCatalogService } from '../../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import { discoveredModelsResult } from '../../../text-generation/models/commit-message-model-discovery-policy'
import type { DiscoverCommitMessageModelsResult } from '../../../text-generation/source-control-text-generation-types'

function commitMessageModelsFromHostCatalog(
  models: readonly AgentSessionModelOption[]
): CommitMessageModel[] {
  return models.map((model) => {
    const thinkingLevels = model.efforts.map((effort) => ({
      id: effort.value,
      label: effort.label
    }))
    return {
      id: model.id,
      label: model.label,
      ...(model.description ? { description: model.description } : {}),
      ...(thinkingLevels.length > 0
        ? {
            thinkingLevels,
            defaultThinkingLevel: thinkingLevels.some((level) => level.id === 'low')
              ? 'low'
              : thinkingLevels[0].id
          }
        : {}),
      ...(model.supportsFastMode ? { supportsFastMode: true } : {}),
      ...(model.supportsAutoMode !== undefined ? { supportsAutoMode: model.supportsAutoMode } : {}),
      ...(model.resolvedModel ? { resolvedModel: model.resolvedModel } : {}),
      ...(model.isDefault ? { isDefault: true } : {})
    }
  })
}

/** Reuse the host's persistent Claude model catalog (agent-model-catalog.db) without spawning a per-visit CLI probe. */
export async function discoverClaudeModelsFromHostCatalog(
  getCatalog: () => Promise<AgentModelCatalogService | undefined>,
  workspacePath: string
): Promise<DiscoverCommitMessageModelsResult | null> {
  const spec = getAgentModelProbeSpec('claude')
  if (!spec) {
    return null
  }
  const catalog = await getCatalog().catch(() => undefined)
  if (!catalog) {
    return null
  }
  const result = await catalog
    .read({ agent: 'claude', workspacePath, waitForListing: true, progress: false })
    .catch(() => null)
  if (!result) {
    return null
  }
  if ((result.origin === 'probe' || result.origin === 'live-session') && result.models.length > 0) {
    return discoveredModelsResult(spec, commitMessageModelsFromHostCatalog(result.models))
  }
  // Honor the host catalog's cached unavailability or in-progress wait timeout instead of spawning a duplicate CLI probe.
  if (result.unavailable) {
    return {
      success: false,
      ...(result.unavailable.reason === 'cliMissing'
        ? { unavailable: { reason: 'cliMissing' as const } }
        : {}),
      error:
        result.unavailable.reason === 'cliMissing'
          ? `${spec.modelDiscovery?.binary ?? spec.binary} not found on PATH. Install ${spec.label} to discover models.`
          : `${spec.label} models are currently unavailable on this host.`
    }
  }
  if (result.waitExpired) {
    return {
      success: false,
      error: `${spec.label} model discovery timed out.`
    }
  }
  return null
}

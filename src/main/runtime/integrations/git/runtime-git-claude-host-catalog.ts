import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { CommitMessageModel } from '#shared/source-control/ai/generation/commit-message-agent-spec'
import { getAgentModelProbeSpec } from '#shared/agent-session/options/model-catalog/agent-model-probe-spec'
import type { AgentSessionModelOption } from '#shared/agent-session/options/model-catalog/agent-session-model-option'
import type { AgentModelCatalogService } from '../../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import { discoveredModelsResult } from '../../../text-generation/models/commit-message-model-discovery-policy'
import type { DiscoverCommitMessageModelsResult } from '../../../text-generation/source-control-text-generation-types'

function commitMessageModelsFromHostCatalog(
  models: readonly AgentSessionModelOption[]
): CommitMessageModel[] {
  return models.map((model) => {
    const thinkingLevels = model.efforts.map(({ value, label }) => ({ id: value, label }))
    return {
      id: model.id,
      label: model.label,
      ...(model.description ? { description: model.description } : {}),
      ...(thinkingLevels.length > 0
        ? {
            thinkingLevels,
            defaultThinkingLevel: thinkingLevels.some((l) => l.id === 'low')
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

/** True when structured Claude sessions apply settings overrides that commit/PR generation omits. */
export function hasStructuredClaudeEnvOverlay(
  settings: Partial<Pick<GlobalSettings, 'agentCmdOverrides' | 'agentDefaultEnv' | 'httpProxyUrl'>>
): boolean {
  return Boolean(
    settings.httpProxyUrl?.trim() ||
    settings.agentCmdOverrides?.claude?.trim() ||
    Object.keys(settings.agentDefaultEnv?.claude ?? {}).length > 0
  )
}

/** Reuse the host's persistent Claude model catalog (agent-model-catalog.db) when its env matches generation. */
export async function discoverClaudeModelsFromHostCatalog(
  getCatalog: () => Promise<AgentModelCatalogService | undefined>,
  workspacePath: string,
  settings: Partial<
    Pick<
      GlobalSettings,
      'agentCmdOverrides' | 'agentDefaultArgs' | 'agentDefaultEnv' | 'httpProxyUrl'
    >
  >,
  forTextGeneration: boolean
): Promise<DiscoverCommitMessageModelsResult | null> {
  if (hasStructuredClaudeEnvOverlay(settings)) {
    return null
  }
  const spec = getAgentModelProbeSpec('claude')
  const catalog = spec ? await getCatalog().catch(() => undefined) : undefined
  // The legacy scope lists without the chat Arguments, which commit/PR generation omits too.
  const legacy = forTextGeneration && !!settings.agentDefaultArgs?.claude?.trim()
  const result = catalog
    ? await catalog
        .read({
          agent: 'claude',
          workspacePath,
          waitForListing: true,
          progress: false,
          ...(legacy ? { legacy } : {})
        })
        .catch(() => null)
    : null
  if (!spec || !result) {
    return null
  }
  if ((result.origin === 'probe' || result.origin === 'live-session') && result.models.length > 0) {
    return discoveredModelsResult(spec, commitMessageModelsFromHostCatalog(result.models))
  }
  // Honor cached unavailability or in-progress wait timeout instead of spawning a duplicate CLI probe.
  if (result.unavailable) {
    const cliMissing = result.unavailable.reason === 'cliMissing'
    return {
      success: false,
      ...(cliMissing ? { unavailable: { reason: 'cliMissing' as const } } : {}),
      error: cliMissing
        ? `${spec.modelDiscovery?.binary ?? spec.binary} not found on PATH. Install ${spec.label} to discover models.`
        : `${spec.label} models are currently unavailable on this host.`
    }
  }
  return result.waitExpired
    ? { success: false, error: `${spec.label} model discovery timed out.` }
    : null
}

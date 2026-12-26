import { requireListedVibeModel } from '../../../../terminal/launch/mistral-vibe/vibe-model-admission'
import type { TuiAgent } from '../../../../../../shared/agent-launch/catalog/tui-agent'
import { getAgentSessionOptionLaunchCatalog } from '../../../../../../shared/agent-session/options/agent-session-option-catalog'
import type { AgentModelCatalogService } from '../../../../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import { OrchestrationError } from '../../../../orchestration/orchestration-error'

export async function checkStructuredWorkerModel(
  read: AgentModelCatalogService['read'],
  agent: TuiAgent,
  sessionId: string,
  options?: Readonly<Record<string, string>>
): Promise<void> {
  if (
    !options?.model ||
    !getAgentSessionOptionLaunchCatalog(agent)?.validatesWorkerEffortFromListing
  ) {
    return
  }
  const { model, effort } = options
  const listing = await read({
    agent,
    sessionId,
    inSessionWorkspace: true,
    waitForListing: true,
    progress: false,
    selectedModel: model,
    relist: true
  })
  if (
    !listing ||
    listing.origin === 'unknown' ||
    listing.unavailable ||
    listing.listingInProgress
  ) {
    throw new OrchestrationError(
      'agent_unconfigured',
      `Could not verify the ${agent} models for this worker.`
    )
  }
  requireListedVibeModel(listing.models, model, effort)
}

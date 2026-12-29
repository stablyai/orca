import type { AgentModelCatalogService } from '../../../native-chat/agent-model-catalog/agent-model-catalog-service'

export async function freshCatalogListsModel(
  catalog: AgentModelCatalogService | undefined,
  { agent, sessionId, model }: { agent: string; sessionId: string; model: string }
): Promise<boolean> {
  if (!catalog) {
    return false
  }
  const operation = catalog.captureRead({ agent, sessionId })
  await catalog.demand({ agent, sessionId, operation })
  // Past its deadline the refresh may not have checked the config, so the old rows still look verified.
  if (!operation.current()) {
    return false
  }
  // Only the probe's listing counts (the live child's may predate the model), and only verified:
  // a failed refresh leaves the old rows behind.
  const listed = catalog.peek(sessionId, true)?.discovered?.models
  return listed?.some((entry) => entry.id === model) === true
}

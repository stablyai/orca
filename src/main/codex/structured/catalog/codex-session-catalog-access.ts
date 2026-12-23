import type { AgentModelCatalogStore } from '../../../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { AgentModelCatalogSessionAccess } from '../../../native-chat/agent-model-catalog/agent-model-catalog-lister'

export type CodexCatalogDemand = { legacy?: boolean; relist?: true }

export type CodexSessionCatalogAccess = AgentModelCatalogSessionAccess & {
  read?: (verifiedOnly?: boolean) => ReturnType<AgentModelCatalogStore['get']>
  demand?: (request?: CodexCatalogDemand) => Promise<unknown>
}

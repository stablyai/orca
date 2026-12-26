import {
  withLiveCatalogListing,
  type AgentModelCatalogLiveListing
} from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { sameListedModels } from '../../native-chat/agent-model-catalog/agent-model-catalog-models'
import type { AcpStructuredOptions } from './acp-structured-options'

/** What one agent process tells the shared model catalog; relisting its models is no newer evidence. */
export class AcpSessionModelListing {
  private listed: AgentModelCatalogLiveListing['models'] = []

  constructor(private readonly options: Pick<AcpStructuredOptions, 'read' | 'configuredDefault'>) {}

  /** `kept`: the process was already running before this app reattached it. */
  start(kept: boolean): AgentModelCatalogLiveListing {
    const { catalogListing } = withLiveCatalogListing(
      this.options.read(),
      this.options.configuredDefault()
    )
    this.listed = catalogListing.models
    return kept ? { ...catalogListing, relisted: 'reattached' } : catalogListing
  }

  update(): AgentModelCatalogLiveListing | undefined {
    const previous = this.listed
    const { models, modelProvider } = this.options.read()
    // A provider selected in this chat does not describe the account catalog.
    if (modelProvider) {
      return undefined
    }
    this.listed = models
    return sameListedModels(models, previous) ? { models, relisted: 'same-models' } : { models }
  }
}

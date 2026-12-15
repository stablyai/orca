import { shouldWarmAccountCatalog } from '../../../shared/settings/managed-catalog-selection'
import type { Store } from '../../persistence/loading-store/store'
import { prewarmStructuredAgentModelCatalogs } from '../../runtime/agent-session/model-catalog/structured-agent-model-catalog-wiring'

export function installProviderAccountCatalogWarmup(store: Store): void {
  store.onSettingsChanged((updates, _settings, _origin, automaticAccountSelection) => {
    // An account switch would otherwise leave the next chat's picker on a cold catalog.
    if (shouldWarmAccountCatalog(updates, automaticAccountSelection)) {
      prewarmStructuredAgentModelCatalogs()
    }
  })
}

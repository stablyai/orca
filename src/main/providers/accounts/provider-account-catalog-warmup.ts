import type { GlobalSettings } from '../../../shared/settings/global-settings-types'
import { prewarmStructuredAgentModelCatalogs } from '../../runtime/agent-session/model-catalog/structured-agent-model-catalog-wiring'
import { affectsAccountCatalog } from './provider-account-settings'

export function warmProviderAccountCatalog(updates: Partial<GlobalSettings>): void {
  // An account switch would otherwise leave the next chat's picker on a cold catalog.
  if (affectsAccountCatalog(updates)) {
    prewarmStructuredAgentModelCatalogs()
  }
}

import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { setZcodePlanLegacySiteResolver } from './zcode-plan-legacy-site'
import type { ZcodePlanSite } from '#shared/agent-accounts/usage-credentials/zcode-plan-sites'
import { readZcodePlanCredentials } from './zcode-plan-list-store'

export async function refreshZcodeSite(rateLimits: RateLimitService): Promise<void> {
  rateLimits.invalidateZcodeCredentialState()
  void import('../native-chat/agent-model-catalog/agent-model-catalog-store')
    .then(({ agentModelCatalogStore }) => {
      agentModelCatalogStore.expireAgent('zcode')
      agentModelCatalogStore.clearAgentUnavailable('zcode', 'notSignedIn')
    })
    .catch(() => {})
  await rateLimits.refresh()
}

export function configureZcodePlans(rateLimits: RateLimitService, site: () => ZcodePlanSite): void {
  setZcodePlanLegacySiteResolver(site)
  rateLimits.setZcodePlanListResolver(readZcodePlanCredentials)
  rateLimits.setZcodePlanConfigResolver(async () => {
    const primary = (await readZcodePlanCredentials())[0]
    if (primary?.error) {
      throw new Error(primary.error)
    }
    return { site: primary?.site ?? 'zai', apiKey: primary?.apiKey ?? '' }
  })
}

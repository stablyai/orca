import type { RateLimitService } from '../rate-limits/service/rate-limit-service'
import { setZcodePlanLegacySiteResolver } from './zcode-plan-legacy-site'
import type { ZcodePlanSite } from '../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import { readZcodePlanCredentials, setPrimaryZcodePlanSite } from './zcode-plan-list-store'

export async function refreshZcodeSite(
  rateLimits: RateLimitService,
  site?: ZcodePlanSite
): Promise<void> {
  if (site) {
    try {
      await setPrimaryZcodePlanSite(site)
    } catch (error) {
      console.warn('[zcode] Failed to sync primary GLM Coding Plan site with settings:', error)
    }
  }
  rateLimits.invalidateZcodeCredentialState()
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

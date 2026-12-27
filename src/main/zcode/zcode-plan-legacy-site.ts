import type { ZcodePlanSite } from '#shared/agent-accounts/usage-credentials/zcode-plan-sites'

let resolver: () => ZcodePlanSite = () => 'zai'

// COMPAT(glm-single-key): single-key profiles need their saved site; remove once single-key migration ends.
export function setZcodePlanLegacySiteResolver(next: () => ZcodePlanSite): void {
  resolver = next
}

export function zcodePlanLegacySite(): ZcodePlanSite {
  return resolver()
}

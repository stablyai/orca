import type { ZcodePlanSite } from '../../shared/agent-accounts/usage-credentials/zcode-plan-sites'

let resolver: () => ZcodePlanSite = () => 'zai'

/** Desktop wires the legacy `zcodePlanSite` setting so migration keeps the old site. */
export function setZcodePlanLegacySiteResolver(next: () => ZcodePlanSite): void {
  resolver = next
}

export function zcodePlanLegacySite(): ZcodePlanSite {
  return resolver()
}

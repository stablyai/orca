import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { sortUsageRosterProviders } from '../usage/usage-headline-sections'

export type StatusRosterEntry = {
  visible: ProviderRateLimits | null
  show: boolean
}

export function collectStatusRosterProviders(
  entries: readonly StatusRosterEntry[]
): ProviderRateLimits[] {
  return sortUsageRosterProviders(
    entries
      .filter(
        (entry): entry is StatusRosterEntry & { visible: ProviderRateLimits } =>
          entry.show && entry.visible !== null
      )
      .map((entry) => entry.visible)
  )
}

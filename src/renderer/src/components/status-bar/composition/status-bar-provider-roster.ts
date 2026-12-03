import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { isOwnerNotSetUpPlaceholder } from '../usage/owner-usage-rate-limits'

export type StatusRosterEntry = {
  visible: ProviderRateLimits | null
  show: boolean
}

export function collectStatusRosterProviders(
  entries: readonly StatusRosterEntry[]
): ProviderRateLimits[] {
  return (
    entries
      .filter(
        (entry): entry is StatusRosterEntry & { visible: ProviderRateLimits } =>
          entry.show && entry.visible !== null
      )
      .map((entry) => entry.visible)
      // Why: the usage row clips from the end, so placeholders give way first.
      .sort((a, b) => Number(isOwnerNotSetUpPlaceholder(a)) - Number(isOwnerNotSetUpPlaceholder(b)))
  )
}

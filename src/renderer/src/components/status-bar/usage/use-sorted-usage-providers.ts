import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useResetCountdownClock } from '@/components/status-bar/usage/useResetCountdownClock'
import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getUsageWindowSections } from '../../../../../shared/agent-usage/display/usage-provider-windows'
import { sortUsageRosterProviders } from './usage-headline-sections'

/** Providers in the chosen order; Soonest reset re-sorts when a reset passes, without a usage refresh. */
export function useSortedUsageProviders(
  providers: readonly ProviderRateLimits[]
): ProviderRateLimits[] {
  const order = useAppStoreKey('usageOrder')
  const now = useResetCountdownClock(
    providers.flatMap((provider) =>
      getUsageWindowSections(provider).flatMap((section) =>
        section.window ? [section.window.resetsAt] : []
      )
    ),
    order === 'soonest-reset'
  )
  return sortUsageRosterProviders(providers, order, now)
}

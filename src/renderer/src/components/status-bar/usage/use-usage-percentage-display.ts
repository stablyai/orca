import { useCallback } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { formatUsagePercentageLabel } from './usage-percentage-label'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  resolveUsagePercentageDisplay,
  type UsagePercentageDisplay
} from '../../../../../shared/agent-usage/display/usage-percentage-display'

export type UsagePercentageDisplayResolver = (provider: string) => UsagePercentageDisplay

/** For surfaces that list several providers. */
export function useUsagePercentageDisplayResolver(): UsagePercentageDisplayResolver {
  const fallback = useAppStoreKey('usagePercentageDisplay')
  const byProvider = useAppStoreKey('usagePercentageDisplayByProvider')
  return useCallback(
    (provider) => resolveUsagePercentageDisplay(fallback, byProvider, provider),
    [fallback, byProvider]
  )
}

export function useUsagePercentageDisplay(provider: string): UsagePercentageDisplay {
  return useUsagePercentageDisplayResolver()(provider)
}

/** "34% used" / "66% left" for one provider, for surfaces with no shared unit header. */
export function useUsagePercentageLabel(provider: string): (usedPercent: number) => string {
  const t = useTranslate()
  const display = useUsagePercentageDisplay(provider)
  return (usedPercent) => formatUsagePercentageLabel(usedPercent, display, t)
}

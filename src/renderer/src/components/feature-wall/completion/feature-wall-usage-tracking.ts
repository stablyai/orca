import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export type FeatureWallUsageProviderConnection = {
  connected: boolean
  label: string
}

export function hasFeatureWallProviderUsageTracking(provider: ProviderRateLimits | null): boolean {
  if (!provider) {
    return false
  }
  return (
    provider.status === 'ok' ||
    provider.session !== null ||
    provider.weekly !== null ||
    (provider.buckets?.length ?? 0) > 0
  )
}

export function getFeatureWallUsageProviderConnection(
  args: {
    managedAccountCount: number | undefined
    systemDefaultDisplayName?: string
    provider: ProviderRateLimits | null
  },
  t: Translate = translate
): FeatureWallUsageProviderConnection {
  const { managedAccountCount } = args
  const tracked = hasFeatureWallProviderUsageTracking(args.provider)
  const connectedLabel = managedAccountCount || (tracked && args.systemDefaultDisplayName)
  if (connectedLabel) {
    return {
      connected: true,
      label: t(
        'auto.components.feature.wall.feature.wall.usage.tracking.00087eecb2',
        'Connected · {{value0}}',
        { value0: connectedLabel }
      )
    }
  }
  if (tracked) {
    return {
      connected: true,
      label: t(
        'auto.components.feature.wall.feature.wall.usage.tracking.cc39a87288',
        'Connected · System default'
      )
    }
  }
  if (managedAccountCount === undefined) {
    return {
      connected: false,
      label: t(
        'auto.components.feature.wall.agents.orchestration.UsageAccountsCard.accountStatusUnknown',
        'Account status unknown'
      )
    }
  }
  return {
    connected: false,
    label: t(
      'auto.components.feature.wall.feature.wall.usage.tracking.b94ec70eda',
      'Tracking not set up'
    )
  }
}

export function hasFeatureWallUsageTracking(args: {
  claudeManagedAccountCount: number
  codexManagedAccountCount: number
  claudeRateLimits: ProviderRateLimits | null
  codexRateLimits: ProviderRateLimits | null
}): boolean {
  return (
    args.claudeManagedAccountCount > 0 ||
    args.codexManagedAccountCount > 0 ||
    hasFeatureWallProviderUsageTracking(args.claudeRateLimits) ||
    hasFeatureWallProviderUsageTracking(args.codexRateLimits)
  )
}

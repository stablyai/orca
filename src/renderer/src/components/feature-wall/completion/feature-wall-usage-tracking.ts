import type { ProviderRateLimits } from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { cliLoginLabel } from '#shared/agent-accounts/cli-login-label'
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
    agent: 'claude' | 'codex'
    managedAccountCount: number | undefined
    provider: ProviderRateLimits | null
  },
  t: Translate = translate
): FeatureWallUsageProviderConnection {
  const { managedAccountCount } = args
  if (managedAccountCount !== undefined && managedAccountCount > 0) {
    return {
      connected: true,
      label: t(
        'auto.components.feature.wall.feature.wall.usage.tracking.00087eecb2',
        'Connected · {{value0}}',
        { value0: managedAccountCount }
      )
    }
  }
  if (hasFeatureWallProviderUsageTracking(args.provider)) {
    return {
      connected: true,
      label: t(
        'auto.components.feature.wall.feature.wall.usage.tracking.00087eecb2',
        'Connected · {{value0}}',
        { value0: cliLoginLabel(args.agent, t) }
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

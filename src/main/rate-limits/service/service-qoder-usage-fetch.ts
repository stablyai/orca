import type {
  ProviderRateLimits,
  UsageReadingAccount
} from '../../../shared/agent-usage/rate-limits/rate-limit-types'
import { fetchQoderRateLimits } from '../providers/qoder/qoder-usage-fetcher'
import { settleSiblingProviderFetch } from './service-sibling-provider-result'

export type QoderRateLimitTarget = {
  configDir: string | null
  provenance: string
  isManagedAccount: boolean
  readingAccount?: UsageReadingAccount
}

export function isQoderReadingAuthenticated(limits: ProviderRateLimits): boolean {
  if (limits.status === 'ok') {
    return true
  }
  const failureKind = limits.usageMetadata?.failureKind
  return (
    limits.status === 'error' &&
    failureKind !== 'missing-credentials' &&
    failureKind !== 'cli-unavailable'
  )
}

export function prepareQoderUsageFetch(
  signal: AbortSignal,
  enabled: boolean,
  previous: ProviderRateLimits,
  target: QoderRateLimitTarget
) {
  return settleSiblingProviderFetch(
    enabled
      ? fetchQoderRateLimits({
          signal,
          configDir: target.configDir,
          provenance: target.provenance,
          isManagedAccount: target.isManagedAccount,
          readingAccount: target.readingAccount
        })
      : Promise.resolve(previous)
  )
}

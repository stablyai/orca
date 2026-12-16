import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import type { UsageReadingAccount } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

export type CodexRateLimitFetchOptions = {
  codexHomePath?: string | null
  /** The saved account that owns `codexHomePath`; named on a successful reading. */
  readingAccount?: UsageReadingAccount
  /** An unselected System default avoids app-server unless its configuration needs guarded RPC. */
  backendUsageOnly?: boolean
  /** Leaves a Refresh's one held request to the app-server probe, which can renew an expired token. */
  withoutRefreshRetry?: boolean
  networkProxySettings?: NetworkProxySettings
  signal?: AbortSignal
}

export function managedLinuxAccountId(options?: CodexRateLimitFetchOptions) {
  return process.platform === 'linux' && options?.readingAccount?.runtime === 'host'
    ? (options.readingAccount.accountId ?? undefined)
    : undefined
}

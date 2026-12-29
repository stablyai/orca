import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import type { UsageReadingAccount } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

export type CodexRateLimitFetchOptions = {
  codexHomePath?: string | null
  /** The saved account that owns `codexHomePath`; named on a successful reading. */
  readingAccount?: UsageReadingAccount
  /** System default allows configured RPC overrides. A plain switch read skips RPC and credits. */
  backendUsageOnly?: boolean | 'plain'
  /** Leaves a Refresh's one held request to the app-server probe, which can renew an expired token. */
  withoutRefreshRetry?: boolean
  networkProxySettings?: NetworkProxySettings
  signal?: AbortSignal
}

import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import type { UsageReadingAccount } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'

export type CodexRateLimitFetchOptions = {
  codexHomePath?: string | null
  /** The saved account that owns `codexHomePath`; named on a successful reading. */
  readingAccount?: UsageReadingAccount
  /** An unselected System default avoids app-server unless its configuration needs guarded RPC. */
  backendUsageOnly?: boolean
  networkProxySettings?: NetworkProxySettings
  signal?: AbortSignal
}

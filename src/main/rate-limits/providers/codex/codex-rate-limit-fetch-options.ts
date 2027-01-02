import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import type { UsageReadingAccount } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { GlobalSettings } from '#shared/settings/global-settings-types'

export type CodexUsageProxySettings = NetworkProxySettings & {
  agentDefaultEnv?: GlobalSettings['agentDefaultEnv']
}

export type CodexRateLimitFetchOptions = {
  codexHomePath?: string | null
  /** The saved account that owns `codexHomePath`; named on a successful reading. */
  readingAccount?: UsageReadingAccount
  /** System default allows configured RPC overrides. A plain switch read skips RPC and credits. */
  backendUsageOnly?: boolean | 'plain'
  /** Leaves a Refresh's one held request to the app-server probe, which can renew an expired token. */
  withoutRefreshRetry?: boolean
  networkProxySettings?: CodexUsageProxySettings
  signal?: AbortSignal
}

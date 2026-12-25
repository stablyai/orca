import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import type { UsageReadingAccount } from '../../../../shared/agent-usage/rate-limits/rate-limit-types'
import type { StructuredAgentCommand } from '../../../native-chat/agent-launch/structured-agent-command-resolution'

export type CodexHostCommandResolver = (
  signal?: AbortSignal
) => Promise<(StructuredAgentCommand & { env: Record<string, string> }) | null>

export type CodexProbeOptions = {
  codexHomePath?: string | null
  resolveHostCommand?: CodexHostCommandResolver
  networkProxySettings?: NetworkProxySettings
}

export type CodexRateLimitFetchOptions = CodexProbeOptions & {
  /** The saved account that owns `codexHomePath`; named on a successful reading. */
  readingAccount?: UsageReadingAccount
  /** An unselected System default avoids app-server unless its configuration needs guarded RPC. */
  backendUsageOnly?: boolean
  /** First readback after the provider confirms redemption with the discovered CLI. */
  afterConfirmedReset?: boolean
  /** Leaves a Refresh's one held request to the app-server probe, which can renew an expired token. */
  withoutRefreshRetry?: boolean
  signal?: AbortSignal
}

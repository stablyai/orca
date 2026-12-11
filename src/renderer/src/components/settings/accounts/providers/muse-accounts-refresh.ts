import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import type { RateLimitState } from '../../../../../../shared/agent-usage/rate-limits/rate-limit-types'

export async function executeMuseRefresh(options: {
  scopeEnvironmentId: string | null
  allowProbe: boolean
  refreshMuseRateLimits: (opts?: { allowProbe?: boolean }) => Promise<void>
  onRemoteRefreshed?: (rateLimits: RateLimitState | null) => void
  onError: (error: unknown) => void
  onDone: () => void
}): Promise<void> {
  try {
    if (options.scopeEnvironmentId) {
      const snapshot = await callRuntimeRpc<ProviderAccountsSnapshot>(
        { kind: 'environment', environmentId: options.scopeEnvironmentId },
        'accounts.list',
        {
          refreshUsage: true,
          refreshProvider: 'muse',
          ...(options.allowProbe ? { allowMuseQuotaProbe: true } : {})
        },
        { timeoutMs: 120_000 }
      )
      options.onRemoteRefreshed?.(snapshot.rateLimits)
    } else {
      await options.refreshMuseRateLimits({ allowProbe: options.allowProbe })
    }
  } catch (error) {
    options.onError(error)
  } finally {
    options.onDone()
  }
}

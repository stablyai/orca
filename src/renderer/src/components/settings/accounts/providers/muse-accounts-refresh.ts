import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'

export async function executeMuseRefresh(options: {
  scopeEnvironmentId: string | null
  allowProbe: boolean
  refreshMuseRateLimits: (opts?: { allowProbe?: boolean }) => Promise<void>
  onRemoteRefreshed?: () => void
  onError: (error: unknown) => void
  onDone: () => void
}): Promise<void> {
  try {
    if (options.scopeEnvironmentId) {
      await callRuntimeRpc(
        { kind: 'environment', environmentId: options.scopeEnvironmentId },
        'accounts.list',
        {
          refreshUsage: true,
          refreshProvider: 'muse',
          ...(options.allowProbe ? { allowMuseQuotaProbe: true } : {})
        },
        { timeoutMs: 120_000 }
      )
      options.onRemoteRefreshed?.()
    } else {
      await options.refreshMuseRateLimits({ allowProbe: options.allowProbe })
    }
  } catch (error) {
    options.onError(error)
  } finally {
    options.onDone()
  }
}

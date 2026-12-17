import type { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import { isDegradedDaemonProvider } from '../routing/is-degraded-daemon-provider'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'

export type DaemonProvider = DaemonPtyRouter | DaemonPtyAdapter | DegradedDaemonPtyProvider

export function getCurrentDaemonAdapter(provider: DaemonProvider): DaemonPtyAdapter {
  if (provider instanceof DaemonPtyRouter || isDegradedDaemonProvider(provider)) {
    return provider.getCurrentAdapter()
  }
  return provider
}

export function getLegacyDaemonAdapters(provider: IPtyProvider): DaemonPtyAdapter[] {
  if (provider instanceof DaemonPtyRouter || isDegradedDaemonProvider(provider)) {
    return [...provider.getLegacyAdapters()]
  }
  return []
}

export function disposeProviderSubscriptionsOnly(provider: DaemonProvider): void {
  if (provider instanceof DaemonPtyRouter) {
    provider.disposeRouterOnly()
    return
  }
  if (isDegradedDaemonProvider(provider)) {
    provider.disposeProviderOnly()
  }
}

export function getAllDaemonAdapters(provider: DaemonProvider): readonly DaemonPtyAdapter[] {
  return provider instanceof DaemonPtyRouter || isDegradedDaemonProvider(provider)
    ? provider.getAllAdapters()
    : [provider]
}

// Partial generation inventories cannot authorize cleanup.
export async function listEveryDaemonGeneration<T>(
  provider: DaemonProvider,
  list: (adapter: DaemonPtyAdapter) => Promise<T[]>
): Promise<T[] | null> {
  const results = await Promise.allSettled(getAllDaemonAdapters(provider).map(list))
  return results.every((r) => r.status === 'fulfilled')
    ? results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    : null
}

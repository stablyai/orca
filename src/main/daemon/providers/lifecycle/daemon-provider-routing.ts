import { DegradedDaemonPtyProvider } from '../routing/degraded-daemon-pty-provider'
import type { DaemonPtyAdapter } from '../adapter/daemon-pty-adapter'
import { DaemonPtyRouter } from '../routing/daemon-pty-router'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'

export type DaemonProvider = DaemonPtyRouter | DaemonPtyAdapter | DegradedDaemonPtyProvider

export function getCurrentDaemonAdapter(provider: DaemonProvider): DaemonPtyAdapter {
  if (provider instanceof DaemonPtyRouter || provider instanceof DegradedDaemonPtyProvider) {
    return provider.getCurrentAdapter()
  }
  return provider
}

export function getLegacyDaemonAdapters(provider: IPtyProvider): DaemonPtyAdapter[] {
  if (provider instanceof DaemonPtyRouter || provider instanceof DegradedDaemonPtyProvider) {
    return [...provider.getLegacyAdapters()]
  }
  return []
}

export function disposeProviderSubscriptionsOnly(provider: DaemonProvider): void {
  if (provider instanceof DaemonPtyRouter) {
    provider.disposeRouterOnly()
    return
  }
  if (provider instanceof DegradedDaemonPtyProvider) {
    provider.disposeProviderOnly()
  }
}

export function getAllDaemonAdapters(provider: DaemonProvider): readonly DaemonPtyAdapter[] {
  return provider instanceof DaemonPtyRouter || provider instanceof DegradedDaemonPtyProvider
    ? provider.getAllAdapters()
    : [provider]
}

export async function discoverRoutedSessions(provider: DaemonProvider): Promise<void> {
  if (provider instanceof DegradedDaemonPtyProvider) {
    // Discover existing daemon sessions so fresh terminals can use the local fallback.
    await provider.discoverDaemonSessions()
  } else if (provider instanceof DaemonPtyRouter) {
    await provider.discoverLegacySessions()
  }
}

/** False while the current daemon never started: no inventory then says what it may run. */
export const inventoriesCurrentDaemon = (provider: DaemonProvider): boolean =>
  !(provider instanceof DegradedDaemonPtyProvider && provider.isCurrentUnavailable)

// Partial generation inventories cannot authorize cleanup.
export async function listEveryDaemonGeneration<T>(
  provider: DaemonProvider,
  list: (adapter: DaemonPtyAdapter) => Promise<T[]>
): Promise<T[] | null> {
  if (!inventoriesCurrentDaemon(provider)) {
    return null
  }
  const results = await Promise.allSettled(getAllDaemonAdapters(provider).map(list))
  return results.every((r) => r.status === 'fulfilled')
    ? results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []))
    : null
}

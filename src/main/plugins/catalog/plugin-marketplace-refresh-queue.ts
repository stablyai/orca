import type { PluginMarketplaceSourceState } from './plugin-marketplace-projection'

export async function runSourceRefresh(
  refreshChains: Map<string, Promise<PluginMarketplaceSourceState>>,
  removingSources: ReadonlyMap<string, number>,
  sourceId: string,
  run: () => Promise<PluginMarketplaceSourceState>
): Promise<PluginMarketplaceSourceState> {
  if (removingSources.has(sourceId)) {
    throw new Error('catalog removal is in progress')
  }
  const previous = refreshChains.get(sourceId) ?? Promise.resolve(null)
  const refresh = previous.catch(() => null).then(run)
  refreshChains.set(sourceId, refresh)
  try {
    return await refresh
  } finally {
    if (refreshChains.get(sourceId) === refresh) {
      refreshChains.delete(sourceId)
    }
  }
}

/** Runs a removal of the source once its in-flight refresh ends; new refreshes are refused until
 *  every overlapping removal ends. */
export async function runSourceRemoval<T>(
  removingSources: Map<string, number>,
  refreshChains: ReadonlyMap<string, Promise<PluginMarketplaceSourceState>>,
  sourceId: string,
  run: () => Promise<T>
): Promise<T> {
  removingSources.set(sourceId, (removingSources.get(sourceId) ?? 0) + 1)
  try {
    await refreshChains.get(sourceId)?.catch(() => undefined)
    return await run()
  } finally {
    const remaining = removingSources.get(sourceId)! - 1
    removingSources.set(sourceId, remaining)
    if (remaining === 0) {
      removingSources.delete(sourceId)
    }
  }
}

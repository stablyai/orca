import type { PluginCatalogRepositoryStore } from './plugin-catalog-repository'
import type { PluginMarketplaceStore } from './plugin-marketplace-store'
import type { PluginMarketplaceTeamPolicy } from './plugin-marketplace-team-policy'

type Reclaim = (repositories: PluginCatalogRepositoryStore | null) => Promise<void>

/**
 * Reclaims the snapshot and retained repository of each catalog that is neither registered nor
 * listed by the loaded team policy, such as a team catalog the policy dropped. Without a loaded
 * policy nothing is reclaimed, since the policy may only be unavailable. `whileRemoving` runs
 * the reclaim behind the source's removal barrier (refreshes refused, an in-flight one finished);
 * the repository's own removal then holds its mutation barrier and waits for active readers.
 * Resolves to how many catalogs it reclaimed.
 */
export async function reclaimUnlistedCatalogs(
  store: PluginMarketplaceStore,
  policy: PluginMarketplaceTeamPolicy,
  whileRemoving: (sourceId: string, reclaim: Reclaim) => Promise<void>
): Promise<number> {
  const isUnlisted = async (sourceId: string): Promise<boolean> =>
    policy.hasPolicy() &&
    !policy.isManaged(sourceId) &&
    !(await store.listSources()).some(({ id }) => id === sourceId)
  if (!policy.hasPolicy()) {
    return 0
  }
  let reclaimed = 0
  for (const sourceId of await store.snapshotSourceIds()) {
    if (await isUnlisted(sourceId)) {
      await whileRemoving(sourceId, async (repositories) => {
        // Why again: a registration or policy may have restored the source while we waited.
        if (await isUnlisted(sourceId)) {
          await store.clearSnapshot(sourceId)
          await repositories?.remove(sourceId)
          reclaimed++
        }
      })
    }
  }
  return reclaimed
}

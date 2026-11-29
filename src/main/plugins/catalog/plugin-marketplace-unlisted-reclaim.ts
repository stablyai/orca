import type { PluginCatalogRepositoryStore } from './plugin-catalog-repository'
import type { PluginMarketplaceStore } from './plugin-marketplace-store'
import type { PluginMarketplaceTeamPolicy } from './plugin-marketplace-team-policy'

type Reclaim = (repositories: PluginCatalogRepositoryStore | null) => Promise<boolean>
type ReclaimResult = { reclaimed: number; failed: number }

// Why bounded: a removal that keeps failing waits for the next policy change instead.
const RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000]

/**
 * Reclaims the retained repository and snapshot of each catalog that is neither registered nor
 * listed by the loaded team policy, such as a team catalog the policy dropped. Without a loaded
 * policy nothing is reclaimed, since the policy may only be unavailable. `whileRemoving` runs
 * the reclaim behind the source's removal barrier (refreshes refused, an in-flight one finished);
 * the repository's removal then holds its mutation barrier and waits for active readers.
 * One catalog's failure does not stop the others.
 */
export async function reclaimUnlistedCatalogs(
  store: PluginMarketplaceStore,
  policy: PluginMarketplaceTeamPolicy,
  whileRemoving: (sourceId: string, reclaim: Reclaim) => Promise<boolean>
): Promise<ReclaimResult> {
  const result = { reclaimed: 0, failed: 0 }
  if (!policy.hasPolicy()) {
    return result
  }
  const snapshots = await store.snapshotSourceIds()
  await store.listSources()
  // Why synchronous: nothing serializes policy changes, so every destructive step rechecks the
  // live policy and registrations immediately before it runs, with no await in between.
  const isUnlisted = (sourceId: string): boolean =>
    policy.hasPolicy() && !policy.isManaged(sourceId) && !store.registeredSource(sourceId)
  for (const sourceId of snapshots) {
    if (!isUnlisted(sourceId)) {
      continue
    }
    try {
      const reclaimed = await whileRemoving(sourceId, (repositories) =>
        reclaimCatalog(store, repositories, sourceId, () => isUnlisted(sourceId))
      )
      result.reclaimed += reclaimed ? 1 : 0
    } catch (error) {
      result.failed++
      console.warn('[plugins] could not reclaim a removed team catalog:', error)
    }
  }
  return result
}

async function reclaimCatalog(
  store: PluginMarketplaceStore,
  repositories: PluginCatalogRepositoryStore | null,
  sourceId: string,
  isUnlisted: () => boolean
): Promise<boolean> {
  // Why the repository first: reconciliation finds catalogs by their snapshot, so the snapshot
  // stays until the private Git copy is gone and a failed removal is retried.
  if (repositories && !(await repositories.remove(sourceId, isUnlisted))) {
    return false
  }
  // Re-authorized while the repository was removed: keep the listing; a refresh reclones it.
  if (!isUnlisted()) {
    return false
  }
  await store.clearSnapshot(sourceId)
  return true
}

/** Runs reclamation, prunes after any reclaim, and retries failed removals in this session. */
export class UnlistedCatalogReclaimer {
  private retry?: ReturnType<typeof setTimeout>
  private attempts = 0

  constructor(
    private readonly store: PluginMarketplaceStore,
    private readonly policy: PluginMarketplaceTeamPolicy,
    private readonly whileRemoving: (sourceId: string, reclaim: Reclaim) => Promise<boolean>,
    private readonly afterReclaim: () => void,
    private readonly retryDelaysMs: readonly number[] = RETRY_DELAYS_MS
  ) {}

  /** Run whenever team policy changes; a new policy restarts the retry schedule. */
  reconcile(): Promise<void> {
    this.attempts = 0
    return this.attempt()
  }

  private async attempt(): Promise<void> {
    clearTimeout(this.retry)
    this.retry = undefined
    const { reclaimed, failed } = await reclaimUnlistedCatalogs(
      this.store,
      this.policy,
      this.whileRemoving
    )
    if (reclaimed > 0) {
      this.afterReclaim()
    }
    const delay = failed > 0 ? this.retryDelaysMs[this.attempts++] : undefined
    if (delay !== undefined) {
      this.retry = setTimeout(() => {
        void this.attempt().catch((error: unknown) => {
          console.warn('[plugins] could not reclaim removed team catalogs:', error)
        })
      }, delay)
      this.retry.unref?.()
    }
  }
}

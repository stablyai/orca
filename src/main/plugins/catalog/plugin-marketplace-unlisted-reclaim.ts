import type { PluginMarketplaceStore } from './plugin-marketplace-store'
import type { PluginMarketplaceTeamPolicy } from './plugin-marketplace-team-policy'

type ReclaimResult = { reclaimed: number; failed: number }

/** The catalog refreshes in flight, so reclamation can wait for one before removing its snapshot. */
export type CatalogRefreshes = {
  settled: (sourceId: string) => Promise<void>
  active: () => readonly string[]
}

// Why bounded: a removal that keeps failing waits for the next policy change instead.
const RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000]

/**
 * Removes the snapshot of each catalog that is neither registered nor listed by the loaded team
 * policy, such as a team catalog the policy dropped, so its artwork can be pruned. Without a
 * loaded policy nothing is reclaimed, since the policy may only be unavailable. Each catalog's
 * in-flight refresh finishes first, so it cannot write the snapshot back; a catalog whose first
 * refresh is still running is a candidate too, since that refresh will write one. One catalog's
 * failure does not stop the others.
 */
export async function reclaimUnlistedCatalogs(
  store: PluginMarketplaceStore,
  policy: Pick<PluginMarketplaceTeamPolicy, 'hasPolicy' | 'isManaged'>,
  refreshes: CatalogRefreshes
): Promise<ReclaimResult> {
  const result = { reclaimed: 0, failed: 0 }
  if (!policy.hasPolicy()) {
    return result
  }
  // Why active refreshes first: a first refresh that publishes and retires between the two
  // observations is then still seen, in flight or on disk.
  const active = refreshes.active()
  const onDisk = await store.snapshotSourceIds()
  await store.listSources()
  const candidates = new Set([...active, ...onDisk])
  // Why synchronous: nothing serializes policy changes, so the removal rechecks the live policy
  // and registrations immediately before it runs, with no await in between.
  const isUnlisted = (sourceId: string): boolean =>
    policy.hasPolicy() && !policy.isManaged(sourceId) && !store.registeredSource(sourceId)
  for (const sourceId of candidates) {
    if (!isUnlisted(sourceId)) {
      continue
    }
    try {
      await refreshes.settled(sourceId)
      if (isUnlisted(sourceId)) {
        await store.clearSnapshot(sourceId)
        result.reclaimed++
      }
    } catch (error) {
      result.failed++
      console.warn('[plugins] could not reclaim a removed team catalog:', error)
    }
  }
  return result
}

/** Runs reclamation, prunes after any reclaim, and retries failed removals and prunes in this
 *  session. */
export class UnlistedCatalogReclaimer {
  private retry?: ReturnType<typeof setTimeout>
  private attempts = 0
  // Why tracked here: once a snapshot is removed, nothing on disk marks its artwork for pruning,
  // so a failed prune must be retried on its own. Why generations: attempts overlap when policy
  // changes during one, and a prune that started before a later reclaim cannot cover what that
  // reclaim freed, so only a prune that started after it clears it.
  private reclaimedGeneration = 0
  private prunedGeneration = 0

  constructor(
    private readonly store: PluginMarketplaceStore,
    private readonly policy: Pick<PluginMarketplaceTeamPolicy, 'hasPolicy' | 'isManaged'>,
    private readonly refreshes: CatalogRefreshes,
    private readonly prune: () => Promise<void>,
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
    // Why caught here: a failed listing must still schedule the retry, which also carries any
    // prune still due from an earlier attempt.
    const { reclaimed, failed } = await reclaimUnlistedCatalogs(
      this.store,
      this.policy,
      this.refreshes
    ).catch((error: unknown): ReclaimResult => {
      console.warn('[plugins] could not list catalogs to reclaim:', error)
      return { reclaimed: 0, failed: 1 }
    })
    if (reclaimed > 0) {
      this.reclaimedGeneration++
    }
    if (this.prunePending()) {
      const covers = this.reclaimedGeneration
      try {
        await this.prune()
        this.prunedGeneration = Math.max(this.prunedGeneration, covers)
      } catch (error) {
        console.warn('[plugins] could not prune removed team catalog artwork:', error)
      }
    }
    const delay =
      failed > 0 || this.prunePending() ? this.retryDelaysMs[this.attempts++] : undefined
    if (delay !== undefined) {
      // Why clear first: an overlapping attempt may already have scheduled a retry.
      clearTimeout(this.retry)
      this.retry = setTimeout(() => {
        void this.attempt().catch((error: unknown) => {
          console.warn('[plugins] could not reclaim removed team catalogs:', error)
        })
      }, delay)
      this.retry.unref?.()
    }
  }

  private prunePending(): boolean {
    return this.reclaimedGeneration > this.prunedGeneration
  }
}

import type { PluginMarketplaceStore } from './plugin-marketplace-store'
import type { PluginMarketplaceTeamPolicy } from './plugin-marketplace-team-policy'

type ReclaimResult = { reclaimed: number; failed: number }

// Why bounded: a removal that keeps failing waits for the next policy change instead.
const RETRY_DELAYS_MS = [30_000, 2 * 60_000, 10 * 60_000]

/**
 * Removes the snapshot of each catalog that is neither registered nor listed by the loaded team
 * policy, such as a team catalog the policy dropped, so its artwork can be pruned. Without a
 * loaded policy nothing is reclaimed, since the policy may only be unavailable. Each catalog's
 * in-flight refresh finishes first, so it cannot write the snapshot back. One catalog's failure
 * does not stop the others.
 */
export async function reclaimUnlistedCatalogs(
  store: PluginMarketplaceStore,
  policy: Pick<PluginMarketplaceTeamPolicy, 'hasPolicy' | 'isManaged'>,
  refreshSettled: (sourceId: string) => Promise<void>
): Promise<ReclaimResult> {
  const result = { reclaimed: 0, failed: 0 }
  if (!policy.hasPolicy()) {
    return result
  }
  const snapshots = await store.snapshotSourceIds()
  await store.listSources()
  // Why synchronous: nothing serializes policy changes, so the removal rechecks the live policy
  // and registrations immediately before it runs, with no await in between.
  const isUnlisted = (sourceId: string): boolean =>
    policy.hasPolicy() && !policy.isManaged(sourceId) && !store.registeredSource(sourceId)
  for (const sourceId of snapshots) {
    if (!isUnlisted(sourceId)) {
      continue
    }
    try {
      await refreshSettled(sourceId)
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
  // Why a flag: once a snapshot is removed, nothing on disk marks its artwork for pruning, so a
  // failed prune must be retried on its own rather than wait for another catalog to reclaim.
  private prunePending = false

  constructor(
    private readonly store: PluginMarketplaceStore,
    private readonly policy: Pick<PluginMarketplaceTeamPolicy, 'hasPolicy' | 'isManaged'>,
    private readonly refreshSettled: (sourceId: string) => Promise<void>,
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
    const { reclaimed, failed } = await reclaimUnlistedCatalogs(
      this.store,
      this.policy,
      this.refreshSettled
    )
    this.prunePending ||= reclaimed > 0
    if (this.prunePending) {
      try {
        await this.prune()
        this.prunePending = false
      } catch (error) {
        console.warn('[plugins] could not prune removed team catalog artwork:', error)
      }
    }
    const delay = failed > 0 || this.prunePending ? this.retryDelaysMs[this.attempts++] : undefined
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

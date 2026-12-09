import { isDeepStrictEqual } from 'node:util'
import type { PairedServerCatalog } from '../../../shared/sidebar-list/catalog/sidebar-project-catalog'
import { relayHostFence, type DescribedRelayHost } from './mobile-relay-host-descriptions'
import type { ReadyWatchHandle } from './mobile-relay-server-catalog-listing'

export type CachedServerCatalog = {
  fence: string
  catalog: PairedServerCatalog | null
  attemptedAt: number
  succeeded: boolean
  dirtyVersion: number
  /** Watch handle that was already ready when this fetch started; null keeps TTL active. */
  coveredByWatch: ReadyWatchHandle | null
  seq: number
}

export type CatalogCommitInput = {
  environmentId: string
  fence: string
  fallbackPrevious: PairedServerCatalog | null
  seq: number
  startedDirtyVersion: number
  startedWatch: ReadyWatchHandle | null
  fetched: PairedServerCatalog | null
  postFences: ReadonlyMap<string, string>
  now: number
}

/** Fence-keyed paired-server catalog cache with dirty-version tracking and watch-coverage freshness. */
export class PairedServerCatalogCache {
  private readonly entries = new Map<string, CachedServerCatalog>()
  private readonly dirtyVersions = new Map<string, number>()

  get(environmentId: string, fence: string): CachedServerCatalog | null {
    const cached = this.entries.get(environmentId)
    return cached?.fence === fence ? cached : null
  }

  dirtyVersionOf(environmentId: string): number {
    return this.dirtyVersions.get(environmentId) ?? 0
  }

  bumpDirty(environmentId: string): void {
    this.dirtyVersions.set(environmentId, this.dirtyVersionOf(environmentId) + 1)
  }

  needsFetch(
    environmentId: string,
    fence: string,
    readyWatch: ReadyWatchHandle | null,
    now: number,
    ttlMs: number
  ): boolean {
    const valid = this.get(environmentId, fence)
    if (!valid || valid.dirtyVersion !== this.dirtyVersionOf(environmentId)) {
      return true
    }
    if (!valid.succeeded) {
      return now - valid.attemptedAt >= ttlMs
    }
    return readyWatch !== null && valid.coveredByWatch === readyWatch
      ? false
      : now - valid.attemptedAt >= ttlMs
  }

  commit(input: CatalogCommitInput): boolean {
    const {
      environmentId,
      fence,
      fallbackPrevious,
      seq,
      startedDirtyVersion,
      startedWatch,
      fetched,
      postFences,
      now
    } = input
    const existing = this.entries.get(environmentId)
    if (postFences.get(environmentId) !== fence) {
      if (existing?.fence === fence) {
        this.entries.delete(environmentId)
      }
      return false
    }
    const sameFence = existing?.fence === fence ? existing : null
    if (fetched !== null && sameFence && sameFence.seq > seq) {
      return false
    }
    const previous = sameFence?.catalog ?? fallbackPrevious
    const changed = fetched !== null && !isDeepStrictEqual(fetched, previous)
    // Preserve previous reference when unchanged or failed; failed attempts never advance seq.
    this.entries.set(environmentId, {
      fence,
      catalog: changed ? fetched : (previous ?? fetched),
      attemptedAt: now,
      succeeded: fetched !== null,
      dirtyVersion: startedDirtyVersion,
      coveredByWatch: fetched !== null ? startedWatch : null,
      seq: fetched !== null ? seq : (sameFence?.seq ?? 0)
    })
    return changed
  }

  collect(
    described: readonly DescribedRelayHost[],
    fences: ReadonlyMap<string, string>
  ): PairedServerCatalog[] {
    return described.flatMap((host) => {
      const fence = relayHostFence(host.identity)
      const cached = this.get(host.environmentId, fence)
      return fences.get(host.environmentId) === fence && cached?.catalog ? [cached.catalog] : []
    })
  }

  retire(environmentId: string): boolean {
    const hadCatalog = this.entries.get(environmentId)?.catalog != null
    this.entries.delete(environmentId)
    this.dirtyVersions.delete(environmentId)
    return hadCatalog
  }

  pruneFences(fences: ReadonlyMap<string, string>): void {
    this.entries.forEach((cached, id) => {
      if (fences.get(id) !== cached.fence) {
        this.entries.delete(id)
        this.dirtyVersions.delete(id)
      }
    })
  }

  markAllStale(): void {
    for (const [id, entry] of this.entries) {
      entry.coveredByWatch = null
      this.bumpDirty(id)
    }
  }

  clear(): void {
    this.entries.clear()
    this.dirtyVersions.clear()
  }
}

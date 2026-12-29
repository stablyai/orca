import { isDeepStrictEqual } from 'node:util'
import { fetchPairedServerCatalog as fetchSharedPairedServerCatalog } from '#shared/sidebar-list/catalog/paired-server-catalog'
import type { PairedServerCatalog } from '#shared/sidebar-list/catalog/sidebar-project-catalog'
import type { MobileDesktopRelayHosts } from './mobile-desktop-relay-hosts'
import { relayHostFence, type DescribedRelayHost } from './mobile-relay-host-descriptions'
import { SERVER_FETCH_TIMEOUT_MS, withinFetchBound } from './server-worktree-fetch'
import { HOSTS_BEFORE, isMethodMissing } from '#shared/older-versions/hosts-before'

export type { PairedServerCatalog } from '#shared/sidebar-list/catalog/sidebar-project-catalog'

export type ProjectCatalogRelayHosts = Pick<
  MobileDesktopRelayHosts,
  'list' | 'call' | 'onStatusChanged' | 'onEnvironmentRetired' | 'onCatalogChanged' | 'watchChanges'
>

export type CachedRelayListing = {
  described: DescribedRelayHost[]
  byId: Map<string, DescribedRelayHost>
  fences: Map<string, string>
  storeWrites: number
}

export type ReadyWatchHandle = { readonly fence: string }
export type WatchOpeningHandle = { opening: Promise<void>; cancel: () => void }

/** Bounded catalog RPC fetch for one paired server, reporting partial failures that withhold watch coverage. */
export async function fetchPairedServerCatalog(
  hosts: Pick<ProjectCatalogRelayHosts, 'call'>,
  host: DescribedRelayHost,
  previous: PairedServerCatalog | null,
  abortController: AbortController
): Promise<{ fetched: PairedServerCatalog | null; partialFailure: boolean }> {
  const opts = {
    timeoutMs: SERVER_FETCH_TIMEOUT_MS,
    expected: host.identity,
    signal: abortController.signal,
    // A cache refresh, on a watch or a list: never a wake of an idle-stopped WSL host.
    background: true
  }
  let partialFailure = false
  const call = async (method: string) => {
    try {
      const response = await hosts.call(host, method, undefined, opts)
      // Older servers may omit project/setup RPCs; only transient errors or group-read failures withhold watch coverage.
      if (
        !response.ok &&
        (method === 'projectGroup.list' || !isMethodMissing(response.error, HOSTS_BEFORE.v1_4_68))
      ) {
        partialFailure = true
      }
      return response
    } catch (error) {
      partialFailure = true
      throw error
    }
  }
  const bounded = await withinFetchBound(
    fetchSharedPairedServerCatalog(host.environmentId, call, previous).catch(() => null),
    SERVER_FETCH_TIMEOUT_MS,
    abortController.signal
  )
  if (bounded === undefined) {
    abortController.abort()
  }
  return { fetched: bounded ?? null, partialFailure }
}

export type CachedServerCatalog = {
  fence: string
  catalog: PairedServerCatalog | null
  attemptedAt: number
  succeeded: boolean
  searchState?: 'confirmed' | 'stale'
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

  /** True only on the first invalidation of a catalog used to offer Show. */
  bumpDirty(environmentId: string): boolean {
    const previous = this.dirtyVersionOf(environmentId)
    this.dirtyVersions.set(environmentId, previous + 1)
    const cached = this.entries.get(environmentId)
    return cached?.searchState === 'confirmed' && cached.dirtyVersion === previous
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
    // A phone may have the same rows but a different answer about whether Show can use them.
    return (
      changed ||
      (!!previous &&
        (sameFence?.succeeded !== (fetched !== null) ||
          (sameFence?.searchState === 'stale' && fetched !== null)))
    )
  }

  collect(
    described: readonly DescribedRelayHost[],
    fences: ReadonlyMap<string, string>
  ): PairedServerCatalog[] {
    return described.flatMap((host) => {
      const fence = relayHostFence(host.identity)
      const cached = this.get(host.environmentId, fence)
      if (fences.get(host.environmentId) !== fence || !cached?.catalog) {
        return []
      }
      return [cached.catalog]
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

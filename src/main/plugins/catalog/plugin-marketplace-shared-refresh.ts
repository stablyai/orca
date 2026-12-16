import type { PluginMarketplaceInstaller } from './plugin-marketplace-installer'
import { compareAppVersions } from '../../../shared/app-lifecycle/identity/app-version'
import { installedCatalogSource } from '../../../shared/plugins/catalog/plugin-installed-catalog'
import { marketplaceInstallOf } from './plugin-marketplace-install-origin'
import type { PluginMarketplaceService } from './plugin-marketplace-service'
import type { PluginMarketplaceSourceState } from './plugin-marketplace-projection'

/** How long one update review's catalog refresh is reused by its other previews. */
const SHARED_REFRESH_WINDOW_MS = 10_000
/** Upper bound for waiting on a catalog refresh during update review when a cached catalog exists. */
const UPDATE_PREVIEW_REFRESH_WAIT_MS = 15_000

type SourceRefresh = (sourceId: string) => Promise<PluginMarketplaceSourceState>

const alwaysAllowed = (): boolean => true

type GuardedRefresh = (
  sourceId: string,
  stillAllowed?: () => boolean
) => Promise<PluginMarketplaceSourceState>

/** A shared download remains authorized while at least one caller still wants it. */
export function coalesceSourceRefresh(refresh: GuardedRefresh): GuardedRefresh {
  const pending = new Map<
    string,
    { promise: Promise<PluginMarketplaceSourceState>; callers: Set<() => boolean> }
  >()
  return (sourceId, stillAllowed = alwaysAllowed) => {
    const inFlight = pending.get(sourceId)
    if (inFlight) {
      inFlight.callers.add(stillAllowed)
      return inFlight.promise
    }
    const callers = new Set([stillAllowed])
    const forget = (): void => {
      if (pending.get(sourceId)?.callers === callers) {
        pending.delete(sourceId)
      }
    }
    const promise = refresh(sourceId, () => {
      if ([...callers].some((allowed) => allowed())) {
        return true
      }
      // A later manual refresh must never join work that has already been canceled.
      forget()
      return false
    }).finally(forget)
    pending.set(sourceId, { promise, callers })
    return promise
  }
}

export type SharedSourceRefresh = ((
  sourceId: string,
  now?: number
) => Promise<PluginMarketplaceSourceState>) & {
  /** Drops a cached refresh entry, e.g. when its marketplace source is removed. */
  evict: (sourceId: string) => void
}

/**
 * Reuses a refresh of a source while it is in flight and for a few seconds after it completes.
 * Why: one update review previews several plugins from the same catalog, one call each.
 */
export function sharedSourceRefresh(refresh: SourceRefresh): SharedSourceRefresh {
  const recent = new Map<
    string,
    {
      settledAt: number | null
      refresh: Promise<PluginMarketplaceSourceState>
      timer: ReturnType<typeof setTimeout> | null
    }
  >()
  const evict = (sourceId: string): void => {
    const entry = recent.get(sourceId)
    if (!entry) {
      return
    }
    if (entry.timer !== null) {
      clearTimeout(entry.timer)
    }
    recent.delete(sourceId)
  }
  return Object.assign(
    (sourceId: string, now?: number) => {
      const explicitNow = now !== undefined
      const timestamp = now ?? Date.now()
      for (const [id, entry] of recent) {
        if (entry.settledAt === null) {
          continue
        }
        const age = timestamp - entry.settledAt
        if (age < 0 || age >= SHARED_REFRESH_WINDOW_MS) {
          evict(id)
        }
      }
      const known = recent.get(sourceId)
      if (known) {
        return known.refresh
      }
      const started = refresh(sourceId)
      const entry: {
        settledAt: number | null
        refresh: Promise<PluginMarketplaceSourceState>
        timer: ReturnType<typeof setTimeout> | null
      } = { settledAt: null, refresh: started, timer: null }
      recent.set(sourceId, entry)
      // Why forget rejections: those mean no usable catalog at all (unknown source, nothing cached),
      // so the next check should try again. A fetch that fails over a cache resolves and is reused.
      started.then(
        () => {
          if (recent.get(sourceId)?.refresh !== started) {
            return
          }
          entry.settledAt = explicitNow ? timestamp : Date.now()
          const timer = setTimeout(() => {
            if (recent.get(sourceId)?.refresh === started) {
              recent.delete(sourceId)
            }
          }, SHARED_REFRESH_WINDOW_MS)
          timer.unref?.()
          entry.timer = timer
        },
        () => {
          if (recent.get(sourceId)?.refresh === started) {
            evict(sourceId)
          }
        }
      )
      return started
    },
    { evict }
  )
}

/**
 * Re-fetches the catalog an installed plugin updates from, before its update preview, unless the
 * cached catalog already offers a newer release this Orca can install. Why: checking a plugin whose
 * cache offers nothing newer must see a release published since the last fetch. A failed or slow
 * fetch keeps the cached catalog, so offline or slow links still preview what Orca knows.
 */
export async function refreshInstalledPluginCatalog(
  services: {
    installer: Pick<PluginMarketplaceInstaller, 'readInstallLockfile' | 'releaseCompatibilityError'>
    marketplace: Pick<PluginMarketplaceService, 'listSources' | 'findPlugin'> & {
      refreshSourceShared: (sourceId: string) => Promise<unknown>
    }
  },
  pluginKey: string,
  waitMs = UPDATE_PREVIEW_REFRESH_WAIT_MS
): Promise<void> {
  try {
    // Why the lock entry, not the cached listing: a snapshot that lost the listing is exactly the
    // one a refresh would repair.
    const lock = await services.installer.readInstallLockfile()
    const entry = lock.plugins[pluginKey] ?? null
    const installed = marketplaceInstallOf(entry)
    const source =
      installed &&
      installedCatalogSource(installed.marketplace, await services.marketplace.listSources())
    if (!source) {
      return
    }
    // Why: the update the user was told about is already cached, so a fetch would only delay its
    // review. A missing, unreadable or incompatible cached offer still refreshes.
    const listing = source.marketplace
      ? await services.marketplace.findPlugin(source.id, pluginKey).catch(() => null)
      : null
    const offered = listing?.release?.version
    if (
      listing &&
      offered &&
      entry &&
      !services.installer.releaseCompatibilityError(listing) &&
      compareAppVersions(offered, entry.version) > 0
    ) {
      return
    }
    const refresh = services.marketplace.refreshSourceShared(source.id)
    if (!source.marketplace) {
      await refresh
      return
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        refresh,
        new Promise<void>((resolve) => {
          timer = setTimeout(resolve, waitMs)
        })
      ])
    } finally {
      clearTimeout(timer)
      void refresh.catch(() => undefined)
    }
  } catch (error) {
    console.warn('[plugins] catalog refresh before update preview failed:', error)
  }
}

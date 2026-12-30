import type { PluginHostListEntry } from '../../../../../shared/plugins/plugin-list-entry'
import type {
  PluginMarketplaceHostListing,
  PluginMarketplaceHostSourceState
} from '../../../../../preload/api/plugins/plugin-host-api'
import { installedCatalogSource } from '../../../../../shared/plugins/catalog/plugin-installed-catalog'

/**
 * The listing from the catalog a plugin was installed from, else the first that lists it. Only a
 * listing from the plugin's own catalog may offer an update; another catalog's is display-only.
 */
export function ownCatalogListing(
  plugin: Pick<PluginHostListEntry, 'source'>,
  candidates: readonly PluginMarketplaceHostListing[],
  sources: readonly PluginMarketplaceHostSourceState[],
  // Why: installs share a few catalogs, so one list build resolves each catalog once.
  resolved = new Map<string, PluginMarketplaceHostSourceState | undefined>()
): {
  listing: PluginMarketplaceHostListing | null
  catalog: PluginMarketplaceHostSourceState | undefined
  ownCatalog: boolean
} {
  const installedFrom = plugin.source?.marketplace
  if (!installedFrom) {
    // Why: with no recorded catalog (older installs) the first listing is the best guess.
    return { listing: candidates[0] ?? null, catalog: undefined, ownCatalog: true }
  }
  const { reference: url, ref } = installedFrom
  // Why the catalog before its listing: the host resolves an update that way, so another
  // catalog's listing never offers an update the host refuses. Older hosts send no ref.
  const key = JSON.stringify([url, ref ?? null])
  if (!resolved.has(key)) {
    resolved.set(
      key,
      ref === undefined
        ? sources.find(({ source }) => source.url === url)
        : installedCatalogSource({ url, ref }, sources)
    )
  }
  const catalog = resolved.get(key)
  const own = catalog && candidates.find((listing) => listing.marketplaceSourceId === catalog.id)
  return { listing: own ?? candidates[0] ?? null, catalog, ownCatalog: own !== undefined }
}

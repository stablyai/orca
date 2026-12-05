import {
  isMarketplaceListingSupported,
  type PluginMarketplaceEntry
} from '../../../shared/plugins/catalog/plugin-marketplace'
import type {
  PluginBlockNotice,
  PluginKillListEntry
} from '../../../shared/plugins/catalog/plugin-kill-list'
import {
  pluginMarketplaceListing,
  type PluginMarketplaceListing
} from './plugin-marketplace-projection'
import type {
  PluginMarketplaceCachedSnapshot,
  PluginMarketplaceRegisteredSource
} from './plugin-marketplace-store'
import type { PluginMarketplaceTeamPolicy } from './plugin-marketplace-team-policy'

/** The service settings a listing reads; moved out of PluginMarketplaceService unchanged. */
export type MarketplaceListingContext = {
  hostVersion: string | null
  getKillListEntry: (pluginKey: string) => (PluginKillListEntry & PluginBlockNotice) | null
  teamPolicy: PluginMarketplaceTeamPolicy
}

export function marketplaceListingFromEntry(
  context: MarketplaceListingContext,
  source: PluginMarketplaceRegisteredSource,
  snapshot: PluginMarketplaceCachedSnapshot,
  entry: PluginMarketplaceEntry
): PluginMarketplaceListing | null {
  return pluginMarketplaceListing({
    source,
    snapshot,
    entry,
    hostVersion: context.hostVersion,
    blocked: context.getKillListEntry(entry.id),
    requiredRules: context.teamPolicy.requiredPluginRules(),
    managedByTeams: context.teamPolicy.managedByTeams(source.source)
  })
}

/** Catalog-order listings of every supported entry in the given snapshots, optionally narrowed by key. */
export function marketplaceListingsFromSnapshots(
  context: MarketplaceListingContext,
  snapshots: {
    source: PluginMarketplaceRegisteredSource
    snapshot: PluginMarketplaceCachedSnapshot
  }[],
  pluginKeys?: ReadonlySet<string>
): PluginMarketplaceListing[] {
  return snapshots.flatMap(({ source, snapshot }) =>
    snapshot.marketplace.plugins
      // Why: hide packs whose contribution kind this build no longer
      // supports (themes/icons/skills) so users never reach a dead install.
      .filter(
        (entry) =>
          (!pluginKeys || pluginKeys.has(entry.id)) &&
          isMarketplaceListingSupported(entry.categories)
      )
      .flatMap((entry) => marketplaceListingFromEntry(context, source, snapshot, entry) ?? [])
  )
}

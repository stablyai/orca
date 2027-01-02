import type {
  PluginInstallSource,
  PluginLockEntry
} from '#shared/plugins/installation/plugin-install-lockfile'
import { isSamePluginSource } from '#shared/plugins/catalog/plugin-marketplace'
import { marketplaceSourceId } from './plugin-marketplace-store'

type MarketplaceInstallSource = Extract<PluginInstallSource, { kind: 'marketplace' }>
export type MarketplaceInstall = {
  sourceId: string
  marketplace: MarketplaceInstallSource['marketplace']
  plugin: MarketplaceInstallSource['plugin']
}

/** The catalog a lock entry was installed from, or null when it was not a marketplace install. */
export function marketplaceInstallOf(entry: PluginLockEntry | null): MarketplaceInstall | null {
  if (entry?.source.kind !== 'marketplace') {
    return null
  }
  const { marketplace, plugin } = entry.source
  return {
    sourceId: marketplaceSourceId({ kind: 'git', url: marketplace.url, ref: marketplace.ref }),
    marketplace,
    plugin
  }
}

/** Whether a catalog source would replace an installed plugin that came from another repository. */
export function marketplaceInstallMoved(
  entry: PluginLockEntry | null,
  source: { url: string; path?: string }
): boolean {
  switch (entry?.source.kind) {
    case 'marketplace':
      return !isSamePluginSource(entry.source.plugin, source)
    case 'git':
      return !isSamePluginSource({ url: entry.source.url }, source)
    case 'local-path':
      return true
    case 'bundled':
    case undefined:
      return false
  }
}

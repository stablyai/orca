import {
  isOfficialMarketplaceGitSource,
  isOfficialOrganizationGitSource,
  isSameGitRepository,
  splitQualifiedPluginKey
} from '../../../shared/plugins/catalog/plugin-marketplace'
import { pluginRepositoryOrigin } from '../../../shared/plugins/catalog/plugin-repository-link'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import type { PluginInstallSourceInfo } from '../../../shared/plugins/installation/plugin-install-source-info'
import { marketplaceSourceId } from '../catalog/plugin-marketplace-store'

/**
 * The source a reinstall of identical bytes kept, read from that install's own record. Official
 * only when the record is from Orca's official catalog and official organization and its stored
 * listing attestation, when it has one, says so; the request's own status never carries over.
 */
export function keptSourceInfo(
  kept: PluginLockEntry,
  requested: PluginInstallSourceInfo
): PluginInstallSourceInfo {
  const info: PluginInstallSourceInfo = {
    kind: 'git',
    official: false,
    publisher: splitQualifiedPluginKey(kept.pluginKey)?.publisher ?? null,
    repository: null,
    url: null,
    ref: null,
    commit: kept.resolvedCommit,
    path: null,
    catalog: null
  }
  const { source } = kept
  switch (source.kind) {
    case 'bundled':
      return { ...info, kind: 'bundled', official: true, commit: null }
    case 'local-path':
      return { ...info, kind: 'local-path', commit: null, path: source.path }
    case 'git':
      return {
        ...info,
        repository: pluginRepositoryOrigin(source.url)?.repository ?? null,
        url: source.url,
        ref: source.ref
      }
    case 'marketplace': {
      const { marketplace, plugin } = source
      // Why the catalog itself may come from the request: a catalog install is only ever replaced from its own catalog.
      const catalog =
        requested.catalog && isSameGitRepository(requested.catalog.url, marketplace.url)
          ? requested.catalog
          : {
              id: marketplaceSourceId({ kind: 'git', url: marketplace.url, ref: marketplace.ref }),
              name: '',
              url: marketplace.url,
              official: isOfficialMarketplaceGitSource(marketplace.url)
            }
      return {
        ...info,
        kind: 'catalog',
        // Why `!== false`: records from before the attestation have none, and fall back to their own URLs.
        official:
          kept.officialListing !== false &&
          isOfficialMarketplaceGitSource(marketplace.url) &&
          isOfficialOrganizationGitSource(plugin.url),
        repository: pluginRepositoryOrigin(plugin.url, plugin.path)?.repository ?? null,
        url: plugin.url,
        ref: plugin.ref,
        catalog
      }
    }
  }
}

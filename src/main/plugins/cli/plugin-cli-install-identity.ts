import {
  isOfficialMarketplaceGitSource,
  isOfficialOrganizationGitSource,
  isSameGitRepository,
  isSamePluginSource,
  pluginSourceLabel,
  splitQualifiedPluginKey
} from '../../../shared/plugins/catalog/plugin-marketplace'
import { pluginRepositoryOrigin } from '../../../shared/plugins/catalog/plugin-repository-link'
import type { PluginInstallSourceInfo } from '../../../shared/plugins/installation/plugin-install-source-info'
import { marketplaceSourceId } from '../catalog/plugin-marketplace-store'
import type {
  PluginInstallSource,
  PluginLockEntry,
  PluginLockfile
} from '../../../shared/plugins/installation/plugin-install-lockfile'
import type {
  PluginCliInstallCandidate,
  PluginInstallLocation
} from './plugin-cli-install-candidates'

function locationOf(source: PluginInstallSource): PluginInstallLocation | null {
  switch (source.kind) {
    case 'marketplace':
      return { kind: 'repository', ...source.plugin }
    case 'git':
      return { kind: 'repository', url: source.url }
    case 'local-path':
      return { kind: 'folder', path: source.path }
    case 'bundled':
      return null
  }
}

function locationLabel(location: PluginInstallLocation | null): string {
  if (!location) {
    return 'Orca (bundled)'
  }
  return location.kind === 'folder' ? location.path : pluginSourceLabel(location)
}

/** The repository or folder an install moves from, or null when it stays put. */
export function pluginInstallMove(
  previous: PluginInstallSource,
  next: PluginInstallLocation
): { from: string; to: string } | null {
  const before = locationOf(previous)
  const same =
    before?.kind === 'repository' && next.kind === 'repository'
      ? isSamePluginSource(before, next)
      : before?.kind === 'folder' && next.kind === 'folder' && before.path === next.path
  return same ? null : { from: locationLabel(before), to: locationLabel(next) }
}

/** Matching bytes do not name an install: the same bytes from another repository, folder or
 *  catalog were installed from somewhere else. */
function installedFromSameSource(
  entry: PluginLockEntry,
  candidate: PluginCliInstallCandidate
): boolean {
  if (pluginInstallMove(entry.source, candidate.location) !== null) {
    return false
  }
  if (candidate.source.kind === 'catalog') {
    return (
      entry.source.kind === 'marketplace' &&
      isSameGitRepository(entry.source.marketplace.url, candidate.source.catalog?.url ?? '')
    )
  }
  return entry.source.kind === candidate.source.kind
}

/** The lockfile's record when it is this candidate's install: same plugin, version, bytes and source. */
export function installedRecordOf(
  lockfile: PluginLockfile | null,
  candidate: PluginCliInstallCandidate
): PluginLockEntry | null {
  const entry = lockfile?.plugins[candidate.pluginKey]
  if (
    !entry ||
    entry.version !== candidate.manifest.version ||
    entry.contentHash !== candidate.contentHash ||
    !installedFromSameSource(entry, candidate)
  ) {
    return null
  }
  return entry
}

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

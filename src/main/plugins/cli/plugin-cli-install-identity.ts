import {
  isSameGitRepository,
  isSamePluginSource,
  pluginSourceLabel,
  splitQualifiedPluginKey
} from '../../../shared/plugins/catalog/plugin-marketplace'
import { pluginRepositoryOrigin } from '../../../shared/plugins/catalog/plugin-repository-link'
import type {
  PluginInstallSource,
  PluginLockEntry,
  PluginLockfile
} from '../../../shared/plugins/installation/plugin-install-lockfile'
import {
  bundledInstallSourceInfo,
  type PluginInstallSourceInfo
} from '../../../shared/plugins/installation/plugin-install-source-info'
import { gitUrlPluginPublisher } from '../../../shared/plugins/installation/plugin-publisher-derivation'
import { marketplaceSourceId } from '../catalog/plugin-marketplace-store'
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

/** A catalog this host has configured; the lockfile keeps only the catalog's repository. */
export type ConfiguredCatalog = { id: string; name: string; url: string; official: boolean }

/** The catalog a marketplace record was listed by. Official status comes from the configured catalog,
 *  since the record cannot vouch for it; a catalog no longer configured is never official. */
function recordedCatalogOf(
  marketplace: { url: string; ref: string },
  catalogs: readonly ConfiguredCatalog[]
): ConfiguredCatalog {
  const configured = catalogs.find((catalog) => isSameGitRepository(catalog.url, marketplace.url))
  return (
    configured ?? {
      id: marketplaceSourceId({ kind: 'git', url: marketplace.url, ref: marketplace.ref }),
      name: marketplace.url,
      url: marketplace.url,
      official: false
    }
  )
}

/** Where the durable record says its bytes came from, as the install report names a source. */
export function recordedSourceInfo(
  entry: PluginLockEntry,
  catalogs: readonly ConfiguredCatalog[] = []
): PluginInstallSourceInfo {
  const { source } = entry
  const repository = (url: string, ref: string, path?: string): PluginInstallSourceInfo => ({
    kind: 'git',
    official: false,
    publisher: gitUrlPluginPublisher(url),
    repository: pluginRepositoryOrigin(url, path)?.repository ?? null,
    url,
    ref,
    commit: entry.resolvedCommit,
    path: null,
    catalog: null
  })
  switch (source.kind) {
    case 'bundled':
      return bundledInstallSourceInfo()
    case 'local-path':
      return {
        kind: 'local-path',
        official: false,
        publisher: null,
        repository: null,
        url: null,
        ref: null,
        commit: null,
        path: source.path,
        catalog: null
      }
    case 'git':
      return repository(source.url, source.ref)
    case 'marketplace': {
      const catalog = recordedCatalogOf(source.marketplace, catalogs)
      return {
        ...repository(source.plugin.url, source.plugin.ref, source.plugin.path),
        kind: 'catalog',
        official: catalog.official,
        publisher: splitQualifiedPluginKey(entry.pluginKey)?.publisher ?? null,
        catalog
      }
    }
  }
}

/** True when the record's source is not the requested one: another repository, folder, kind, commit or ref. */
export function recordDiffersFromRequest(
  entry: PluginLockEntry,
  candidate: PluginCliInstallCandidate
): boolean {
  if (pluginInstallMove(entry.source, candidate.location) !== null) {
    return true
  }
  if (entry.resolvedCommit !== candidate.resolvedCommit) {
    return true
  }
  const recorded = recordedSourceInfo(entry)
  if (recorded.kind !== candidate.source.kind) {
    return true
  }
  // Why both named: an empty ref is the default branch, which the record and the request may name differently.
  return Boolean(recorded.ref && candidate.source.ref && recorded.ref !== candidate.source.ref)
}

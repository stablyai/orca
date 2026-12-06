import { isSamePluginSource } from '../../../shared/plugins/catalog/plugin-marketplace'
import {
  installedCatalogSource,
  isSameCatalogSource
} from '../../../shared/plugins/catalog/plugin-installed-catalog'
import { join } from 'node:path'
import { pluginCatalogReleaseError } from '../../../shared/plugins/catalog/plugin-catalog-release'
import { pluginCatalogReleaseCompatibilityError } from '../../../shared/plugins/manifest/plugin-manifest-compatibility'
import type { PluginManifest } from '../../../shared/plugins/manifest/plugin-manifest'
import type { PluginLockEntry } from '../../../shared/plugins/installation/plugin-install-lockfile'
import { getUserPluginsDir } from '../discovery/plugin-discovery'
import { pluginTreeHashMatches } from '../artifacts/plugin-content-integrity'
import { readPluginLockfile } from '../installation/plugin-install-lockfile-store'
import { serializePluginMutation } from '../installation/plugin-mutation-queue'
import { readInstalledCatalogOffer } from '../installation/plugin-install-provenance'
import type {
  PluginMarketplaceListing,
  PluginMarketplaceService
} from './plugin-marketplace-service'

/** What the approval and install fences read: the live catalog, under the source's snapshot lock. */
type CatalogSnapshotReader = Pick<PluginMarketplaceService, 'withSourceSnapshot' | 'findPlugin'>

export const CATALOG_REFRESH_PENDING =
  'The plugin catalog is still updating. Try again in a moment.'

export function marketplaceInstallRefreshError(error: unknown): string {
  return error instanceof Error && error.message === CATALOG_REFRESH_PENDING
    ? error.message
    : 'marketplace refresh failed; review the plugin again'
}

export class MarketplaceReviewRequiredError extends Error {
  constructor() {
    super('marketplace changed after preview; review the plugin again')
  }
}

export async function waitForMarketplaceSourceRefresh(
  pending: Promise<unknown> | undefined
): Promise<void> {
  if (!pending) {
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(CATALOG_REFRESH_PENDING)), 10_000)
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

type CatalogOffer = Pick<
  PluginMarketplaceListing,
  'marketplaceSourceId' | 'pluginKey' | 'source' | 'release'
>

/** What the staged bytes were checked against: this host, and the manifest a fresh install reads. */
export type StagedInstallRequirements = { hostVersion: string; manifest: PluginManifest }

/** Only the admitted offer must stay fixed; another plugin's catalog edit is unrelated. A refresh
 *  may still change what the release requires (minimum Orca, execution profile, contributions),
 *  so the refreshed release is checked against the staged manifest here, with the same rules a
 *  fresh install applies, before anything is written. */
export function withMarketplaceInstallEligibility<T>(
  marketplace: CatalogSnapshotReader,
  expected: CatalogOffer,
  staged: StagedInstallRequirements,
  write: () => T | Promise<T>
): Promise<T> {
  return marketplace.withSourceSnapshot(expected.marketplaceSourceId, async () => {
    const listing = await marketplace.findPlugin(expected.marketplaceSourceId, expected.pluginKey)
    if (
      !listing ||
      listing.blockedByKillList ||
      !isSamePluginSource(listing.source, expected.source) ||
      listing.source.ref !== expected.source.ref ||
      listing.release?.version !== expected.release?.version ||
      listing.release?.commit !== expected.release?.commit ||
      listing.release?.contentHash !== expected.release?.contentHash
    ) {
      throw new MarketplaceReviewRequiredError()
    }
    const release = listing.release
    if (release) {
      const incompatible = pluginCatalogReleaseCompatibilityError(release, staged.hostVersion)
      if (incompatible) {
        throw new Error(incompatible)
      }
      // Why these two are the release's own: the commit and hash above already equal the bytes
      // staging verified against the release, so only the requirements can still differ here.
      const mismatch = pluginCatalogReleaseError({
        release,
        manifest: staged.manifest,
        resolvedCommit: release.commit,
        contentHash: release.contentHash
      })
      if (mismatch) {
        throw new Error(`marketplace changed after preview; review the plugin again: ${mismatch}`)
      }
    }
    return write()
  })
}

/** Approval grants the installed bytes a configured catalog still lists, not its historical revision. */
export function withInstalledMarketplaceEligibility(
  marketplace: CatalogSnapshotReader & Pick<PluginMarketplaceService, 'listConfiguredSources'>,
  userDataPath: string,
  pluginKey: string,
  write: (installed: PluginLockEntry) => void
): Promise<void> {
  return serializePluginMutation(getUserPluginsDir(userDataPath), async () => {
    const entry = (await readPluginLockfile(getUserPluginsDir(userDataPath))).plugins[pluginKey]
    if (!entry) {
      throw new MarketplaceReviewRequiredError()
    }
    if (entry.source.kind !== 'marketplace') {
      return write(entry)
    }
    const installedSource = entry.source
    const source = installedCatalogSource(
      installedSource.marketplace,
      await marketplace.listConfiguredSources()
    )
    if (!source) {
      throw new MarketplaceReviewRequiredError()
    }
    return marketplace.withSourceSnapshot(source.id, async () => {
      const listing = await marketplace.findPlugin(source.id, pluginKey)
      const releases = listing?.releases ?? (listing?.release ? [listing.release] : null)
      let listed =
        listing &&
        (releases
          ? releases.some(
              (release) =>
                release.version === entry.version &&
                pluginTreeHashMatches(release.contentHash, entry.contentHash)
            )
          : isSamePluginSource(listing.source, installedSource.plugin) &&
            listing.source.ref === installedSource.plugin.ref)
      if (listing && !releases && !listed) {
        const offer = await readInstalledCatalogOffer(
          join(getUserPluginsDir(userDataPath), pluginKey)
        )
        listed = Boolean(
          offer?.pluginKey === entry.pluginKey &&
          offer.version === entry.version &&
          offer.contentHash === entry.contentHash &&
          offer.consentFingerprint === entry.consentFingerprint &&
          offer.source.kind === 'marketplace' &&
          isSameCatalogSource(offer.source.marketplace, installedSource.marketplace) &&
          isSamePluginSource(listing.source, offer.source.plugin) &&
          listing.source.ref === offer.source.plugin.ref
        )
      }
      if (!listed || listing?.blockedByKillList) {
        throw new MarketplaceReviewRequiredError()
      }
      return write(entry)
    })
  })
}

/** Why the listing's release cannot run on this host, or null when it can or has no release. */
export function listingReleaseCompatibilityError(
  listing: PluginMarketplaceListing,
  hostVersion: string
): string | null {
  return listing.release
    ? pluginCatalogReleaseCompatibilityError(listing.release, hostVersion)
    : null
}

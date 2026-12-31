import { join } from 'node:path'
import { PluginPreviewLoads, inspectPreviewFiles } from './plugin-preview-loads'
import type { PluginImageCache } from '../media/plugin-image-cache'
import { pluginCatalogReleaseCompatibilityError } from '#shared/plugins/manifest/plugin-manifest-compatibility'
import { isQualifiedPluginKey } from '#shared/plugins/manifest/plugin-manifest'
import { getUserPluginsDir } from '../discovery/plugin-discovery'
import type { PluginInstallResult } from '../installation/plugin-install'
import type {
  PluginMarketplaceListing,
  PluginMarketplaceService
} from './plugin-marketplace-service'
import { isSamePluginSource } from '#shared/plugins/catalog/plugin-marketplace'
import { installedCatalogSource } from '#shared/plugins/catalog/plugin-installed-catalog'
import { releaseAuthorRepository } from '#shared/plugins/catalog/plugin-repository-link'
import {
  chatAppApprovalNotice,
  latestChatAppApprovalNotice,
  refreshApprovedChatApps
} from '../chat-apps/chat-app-approval'
import { installedCatalogMissingError } from '../installation/plugin-catalog-install-guard'
import {
  marketplaceInstallMoved,
  marketplaceInstallOf,
  type MarketplaceInstall
} from './plugin-marketplace-install-origin'
import type {
  PluginLockEntry,
  PluginLockfile
} from '#shared/plugins/installation/plugin-install-lockfile'
import type { PluginInstallTrigger } from '../../telemetry/plugin-install-telemetry'
import type {
  PluginMarketplaceInstallPreview,
  PluginMarketplaceInstallResult,
  PluginMarketplacePreviewIdentity
} from './plugin-marketplace-installer-types'

export type {
  PluginMarketplaceInstallPreview,
  PluginMarketplaceInstallResult,
  PluginMarketplacePreviewIdentity
} from './plugin-marketplace-installer-types'

export class PluginMarketplaceInstaller {
  private readonly previewLoads: PluginPreviewLoads
  private readonly marketplace: PluginMarketplaceService
  private readonly userDataPath: string
  private readonly hostVersion: string
  private readonly blockedPluginReason: (pluginKey: string) => string | null
  private readonly imageCache: PluginImageCache | null
  private readonly revokeConsent: (pluginKey: string) => () => Promise<void>

  constructor(options: {
    marketplace: PluginMarketplaceService
    userDataPath: string
    hostVersion: string
    blockedPluginReason?: (pluginKey: string) => string | null
    imageCache?: PluginImageCache
    /** Drops the stored approval at once; the returned step applies it to running plugins. */
    revokeConsent: (pluginKey: string) => () => Promise<void>
  }) {
    this.imageCache = options.imageCache ?? null
    this.previewLoads = new PluginPreviewLoads(options.imageCache)
    this.revokeConsent = options.revokeConsent
    this.marketplace = options.marketplace
    this.userDataPath = options.userDataPath
    this.hostVersion = options.hostVersion
    this.blockedPluginReason = options.blockedPluginReason ?? (() => null)
  }

  async preview(
    marketplaceSourceId: string,
    pluginKey: string
  ): Promise<PluginMarketplaceInstallPreview> {
    let listing = await this.requireListing(marketplaceSourceId, pluginKey)
    let listIsFresh = false
    if (listing.uncheckedVersion) {
      // It may have been checked since Orca last loaded the list.
      listIsFresh = await refreshApprovedChatApps()
      listing = await this.requireListing(marketplaceSourceId, pluginKey)
    }
    const incompatible = this.releaseCompatibilityError(listing)
    if (incompatible) {
      throw new Error(incompatible)
    }
    const files = await this.previewLoads.load(listing, () =>
      inspectPreviewFiles(listing, this.hostVersion, this.imageCache)
    )
    const authorRepository = releaseAuthorRepository(listing.release)
    // An old list can only say "not checked"; whether Orca could look just now says more.
    const known = listing.blockedByKillList
    const blocked =
      known && (listIsFresh || !known.unchecked)
        ? known
        : await (listIsFresh ? chatAppApprovalNotice : latestChatAppApprovalNotice)({
            ...files,
            pluginKey
          })
    // Why every preview, not only updates: an install link to an installed plugin replaces it too.
    const moved = marketplaceInstallMoved(await this.readLockEntry(pluginKey), listing.source)
    return {
      marketplaceSourceId,
      marketplaceName: listing.marketplaceName,
      marketplaceOwner: listing.marketplaceOwner,
      marketplaceCommit: listing.marketplaceCommit,
      pluginKey,
      source: listing.source,
      ...files,
      official: listing.official,
      ...(listing.managedByTeams ? { managedByTeams: listing.managedByTeams } : {}),
      bundled: listing.bundled,
      ...(blocked ? { blockedByKillList: blocked } : {}),
      ...(moved ? { repositoryMoved: true as const } : {}),
      // Why: the update review links history there; Orca's community mirror has no branches.
      ...(authorRepository ? { authorRepository } : {})
    }
  }

  async install(
    preview: PluginMarketplacePreviewIdentity,
    options: {
      requireInstalled?: boolean
      requireMissing?: boolean
      expectedInstalledContentHash?: string
      trigger?: PluginInstallTrigger
      stillAllowed?: () => boolean
    } = {}
  ): Promise<PluginMarketplaceInstallResult> {
    const listing = await this.requireListing(preview.marketplaceSourceId, preview.pluginKey)
    const blockedReason =
      listing.blockedByKillList?.reason ?? this.blockedPluginReason(preview.pluginKey)
    if (blockedReason) {
      return {
        ok: false,
        error:
          listing.blockedByKillList?.team || listing.blockedByKillList?.unchecked
            ? blockedReason
            : `plugin is blocked by Orca's safety list: ${blockedReason}`
      }
    }
    const incompatible = this.releaseCompatibilityError(listing)
    if (incompatible) {
      return { ok: false, error: incompatible }
    }
    // A newer catalog commit that still pins the previewed release did not change this plugin.
    if (
      listing.marketplaceCommit !== preview.marketplaceCommit &&
      (listing.release?.commit !== preview.resolvedCommit ||
        !isSamePluginSource(listing.source, preview.source))
    ) {
      return { ok: false, error: 'marketplace changed after preview; review the plugin again' }
    }
    const registeredCatalogs = await this.marketplace.listSources()
    const sourceState = registeredCatalogs.find(({ id }) => id === preview.marketplaceSourceId)
    if (!sourceState) {
      return { ok: false, error: 'marketplace source is no longer configured' }
    }
    // Why an object: the hook assigns these from a callback, which narrowing of a `let` ignores.
    const replaced: {
      version: string | null
      repositoryMoved: boolean
      applyRevokedConsent?: () => Promise<void>
    } = { version: null, repositoryMoved: false }
    const { installPluginFromMarketplace } = await import('../installation/plugin-install')
    let result: PluginInstallResult
    try {
      result = await installPluginFromMarketplace({
        pluginsDir: getUserPluginsDir(this.userDataPath),
        hostVersion: this.hostVersion,
        expectedPluginKey: preview.pluginKey,
        expectedResolvedCommit: preview.resolvedCommit,
        marketplace: {
          url: sourceState.source.url,
          ref: sourceState.source.ref,
          resolvedCommit: listing.marketplaceCommit
        },
        registeredCatalogs,
        plugin: {
          url: listing.source.url,
          ref: listing.source.ref,
          ...(listing.source.path ? { path: listing.source.path } : {})
        },
        ...(listing.release ? { release: listing.release } : {}),
        blockedPluginReason: (key) => {
          if (
            options.stillAllowed?.() === false ||
            !this.marketplace.allowsSource(sourceState.source)
          ) {
            return 'The team plugin policy changed during installation.'
          }
          return this.blockedPluginReason(key)
        },
        ...(options.requireInstalled ? { requireInstalled: true } : {}),
        ...(options.requireMissing ? { requireMissing: true } : {}),
        ...(options.expectedInstalledContentHash
          ? { expectedInstalledContentHash: options.expectedInstalledContentHash }
          : {}),
        beforePublish: async (priorEntry) => {
          replaced.version = priorEntry?.version ?? null
          replaced.repositoryMoved = marketplaceInstallMoved(priorEntry, listing.source)
          if (replaced.repositoryMoved) {
            // Why revoke before publishing: a content-only fingerprint does not name its repository.
            replaced.applyRevokedConsent = this.revokeConsent(preview.pluginKey)
          }
        }
      })
    } finally {
      // Why outside the install queue: applying waits on the plugin service queue, which an
      // uninstall holds while it waits for the install queue. Why finally: an install that fails
      // or rejects after the drop must still stop what the dropped approval was running.
      await replaced.applyRevokedConsent?.()
    }
    if (result.ok) {
      void import('../../telemetry/plugin-install-telemetry')
        .then(({ pluginInstallKind, trackPluginInstalled }) => {
          trackPluginInstalled({
            marketplaceUrl: sourceState.source.url,
            plugin_key: result.pluginKey,
            version: result.version,
            kind: pluginInstallKind(replaced.version, result.version),
            trigger: options.trigger ?? 'catalog'
          })
        })
        .catch(() => {})
    }
    return result.ok && replaced.repositoryMoved ? { ...result, repositoryMoved: true } : result
  }

  /** Why: one read lets a pass over every plugin skip a full lockfile recovery per plugin. */
  async readInstallLockfile(): Promise<PluginLockfile> {
    const { readPluginLockfile } = await import('../installation/plugin-install')
    return readPluginLockfile(getUserPluginsDir(this.userDataPath))
  }

  private async readLockEntry(pluginKey: string): Promise<PluginLockEntry | null> {
    return (await this.readInstallLockfile()).plugins[pluginKey] ?? null
  }

  /** The catalog an installed plugin came from, or null when it was not a marketplace install. */
  private async readMarketplaceInstall(
    pluginKey: string,
    lock?: PluginLockfile
  ): Promise<MarketplaceInstall | null> {
    return marketplaceInstallOf(
      lock ? (lock.plugins[pluginKey] ?? null) : await this.readLockEntry(pluginKey)
    )
  }

  async previewInstalledUpdate(pluginKey: string): Promise<PluginMarketplaceInstallPreview> {
    const installed = await this.readMarketplaceInstall(pluginKey)
    if (!installed) {
      throw new Error(`plugin ${pluginKey} was not installed from a marketplace`)
    }
    const sources = await this.marketplace.listSources()
    const source = installedCatalogSource(installed.marketplace, sources)
    if (!source) {
      throw new Error(installedCatalogMissingError(pluginKey, installed.marketplace, sources))
    }
    return this.preview(source.id, pluginKey)
  }

  /** The own-catalog listing an installed plugin would update from, read from caches only. */
  async findInstalledUpdateListing(
    pluginKey: string,
    lock?: PluginLockfile
  ): Promise<{
    listing: PluginMarketplaceListing
    officialCatalog: boolean
  } | null> {
    const from = (await this.readMarketplaceInstall(pluginKey, lock))?.marketplace
    const source = from && installedCatalogSource(from, await this.marketplace.listSources())
    const listing = source ? await this.marketplace.findPlugin(source.id, pluginKey) : null
    return listing ? { listing, officialCatalog: source?.official === true } : null
  }

  /** What `rollback` would restore, read only when the UI asks. */
  async rollbackVersion(pluginKey: string): Promise<string | null> {
    if (!isQualifiedPluginKey(pluginKey)) {
      return null
    }
    const { readPluginRollbackVersion } = await import('../installation/plugin-rollback-candidate')
    return readPluginRollbackVersion(join(getUserPluginsDir(this.userDataPath), pluginKey))
  }

  async rollback(pluginKey: string): Promise<PluginInstallResult> {
    const { rollbackInstalledPlugin } = await import('../installation/plugin-install')
    return rollbackInstalledPlugin({
      pluginsDir: getUserPluginsDir(this.userDataPath),
      pluginKey,
      hostVersion: this.hostVersion,
      blockedPluginReason: this.blockedPluginReason
    })
  }

  releaseCompatibilityError(listing: PluginMarketplaceListing): string | null {
    return listing.release
      ? pluginCatalogReleaseCompatibilityError(listing.release, this.hostVersion)
      : null
  }

  private async requireListing(
    marketplaceSourceId: string,
    pluginKey: string
  ): Promise<PluginMarketplaceListing> {
    const listing = await this.marketplace.findPlugin(marketplaceSourceId, pluginKey)
    if (!listing) {
      throw new Error(`plugin ${pluginKey} is not listed by marketplace ${marketplaceSourceId}`)
    }
    return listing
  }
}

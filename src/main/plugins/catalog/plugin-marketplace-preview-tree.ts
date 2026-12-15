import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PLUGIN_COMMIT_PATTERN } from '../../../shared/plugins/installation/plugin-install-lockfile'
import type { PluginImageCache } from '../media/plugin-image-cache'
import type { PluginMarketplaceInstallPreview } from './plugin-marketplace-installer-types'
import type { PluginMarketplaceListing } from './plugin-marketplace-service'
import { PluginPreviewReadQueue } from './plugin-preview-read-queue'

/** What a preview learns from the plugin's own files; the rest comes from the listing. */
export type PluginMarketplacePreviewTree = Pick<
  PluginMarketplaceInstallPreview,
  | 'resolvedCommit'
  | 'contentHash'
  | 'consentFingerprint'
  | 'manifest'
  | 'images'
  | 'vmRecipeIdentities'
>

// Why 2: a slow link splits its bandwidth across downloads, and each one has its own Git timeout.
const PREVIEW_DOWNLOADS_AT_ONCE = 2
const PREVIEW_TREES_KEPT = 32
// Why well under the image cache's 30-minute prune grace: a reused preview still names its images.
const PREVIEW_TREE_KEEP_MS = 10 * 60 * 1000

export function createPluginPreviewTreeReads(): PluginPreviewReadQueue<PluginMarketplacePreviewTree> {
  return new PluginPreviewReadQueue({
    maxRunning: PREVIEW_DOWNLOADS_AT_ONCE,
    maxKept: PREVIEW_TREES_KEPT,
    keepMs: PREVIEW_TREE_KEEP_MS
  })
}

/** The listing's Git ref: a pinned release names its commit; the listed ref is only what the author calls it. */
function previewRef(listing: PluginMarketplaceListing): string {
  return listing.release?.commit ?? listing.source.ref
}

/** Everything that decides the downloaded files and their inspection. `keep` only for an exact
 *  commit: a branch or tag can move, and a reused read would then offer a stale release. */
export function pluginPreviewTreeKey(
  marketplaceSourceId: string,
  pluginKey: string,
  listing: PluginMarketplaceListing
): { key: string; keep: boolean } {
  const ref = previewRef(listing)
  return {
    key: JSON.stringify([
      marketplaceSourceId,
      pluginKey,
      listing.source.url,
      ref,
      listing.source.path ?? null,
      listing.release ?? null
    ]),
    keep: PLUGIN_COMMIT_PATTERN.test(ref.trim())
  }
}

export async function readPluginMarketplacePreviewTree(input: {
  listing: PluginMarketplaceListing
  pluginKey: string
  hostVersion: string
  imageCache: PluginImageCache | null
}): Promise<PluginMarketplacePreviewTree> {
  const { listing, pluginKey } = input
  const stagingDirectory = await mkdtemp(join(tmpdir(), 'orca-plugin-marketplace-preview-'))
  try {
    const [
      { checkoutPluginGitSource },
      { inspectPluginInstallTree },
      { cachePluginPreviewImages }
    ] = await Promise.all([
      import('../installation/plugin-git-repository'),
      import('../installation/plugin-install-staging'),
      import('./plugin-marketplace-preview-images')
    ])
    const resolvedCommit = await checkoutPluginGitSource({
      url: listing.source.url,
      ref: previewRef(listing),
      ...(listing.source.path ? { path: listing.source.path } : {}),
      destination: stagingDirectory,
      workingDirectory: tmpdir()
    })
    const inspection = await inspectPluginInstallTree({
      rootDir: stagingDirectory,
      hostVersion: input.hostVersion,
      identity: { pluginKey },
      ...(listing.release ? { release: { record: listing.release, resolvedCommit } } : {})
    })
    if (!inspection.ok) {
      throw new Error(inspection.error)
    }
    const images = await cachePluginPreviewImages(
      input.imageCache,
      stagingDirectory,
      inspection.manifest
    )
    const vmRecipeIdentities =
      inspection.manifest.contributes.vmRecipes.length > 0
        ? await (
            await import('../contributions/plugin-vm-recipe-identities')
          ).readPluginVmRecipeIdentities(stagingDirectory, inspection.manifest)
        : undefined
    return {
      resolvedCommit,
      contentHash: inspection.contentHash,
      consentFingerprint: inspection.consentFingerprint,
      manifest: inspection.manifest,
      ...(images ? { images } : {}),
      ...(vmRecipeIdentities !== undefined ? { vmRecipeIdentities } : {})
    }
  } finally {
    await rm(stagingDirectory, { recursive: true, force: true })
  }
}

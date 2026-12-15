import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PluginImageCache } from '../media/plugin-image-cache'
import { BoundedMap } from '../../../shared/collections/bounded-map'
import { InFlightPromiseDedupe } from '../../../shared/concurrency/in-flight-promise-dedupe'
import { PrioritySemaphore } from '../../../shared/concurrency/priority-semaphore'
import type { PluginMarketplaceListing } from './plugin-marketplace-service'
import type { PluginMarketplaceInstallPreview } from './plugin-marketplace-installer-types'

// Shorter than the image cache's grace window for preview-only images.
const MAX_AGE_MS = 5 * 60 * 1000

type PreviewFiles = Pick<
  PluginMarketplaceInstallPreview,
  | 'resolvedCommit'
  | 'contentHash'
  | 'consentFingerprint'
  | 'manifest'
  | 'images'
  | 'vmRecipeIdentities'
>

export class PluginPreviewLoads {
  private readonly slots = new PrioritySemaphore(2)
  private readonly pending = new InFlightPromiseDedupe<PreviewFiles>(0)
  private readonly cached = new BoundedMap<string, { files: PreviewFiles; expiresAt: number }>({
    maxEntries: 16
  })

  load(
    listing: PluginMarketplaceListing,
    inspect: () => Promise<PreviewFiles>
  ): Promise<PreviewFiles> {
    const { marketplaceSourceId, marketplaceCommit, pluginKey, source, release } = listing
    const key = JSON.stringify([
      marketplaceSourceId,
      marketplaceCommit,
      pluginKey,
      source.url,
      source.path,
      source.ref,
      release?.commit,
      release?.contentHash
    ])
    const hit = this.cached.get(key)
    if (hit && hit.expiresAt > Date.now()) {
      return Promise.resolve(hit.files)
    }
    return this.pending.run(key, async () => {
      const free = await this.slots.acquire(0)
      try {
        const files = await inspect()
        // An unpinned branch or tag may move without a catalog change.
        if (release) {
          this.cached.set(key, { files, expiresAt: Date.now() + MAX_AGE_MS })
        }
        return files
      } finally {
        free()
      }
    })
  }
}

export async function inspectPreviewFiles(
  listing: PluginMarketplaceListing,
  hostVersion: string,
  imageCache: PluginImageCache | null
): Promise<PreviewFiles> {
  const { pluginKey } = listing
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
      // Why: a pinned release names its commit; the listed ref is only what the author calls it.
      ref: listing.release?.commit ?? listing.source.ref,
      ...(listing.source.path ? { path: listing.source.path } : {}),
      destination: stagingDirectory,
      workingDirectory: tmpdir()
    })
    const inspection = await inspectPluginInstallTree({
      rootDir: stagingDirectory,
      hostVersion,
      identity: { pluginKey },
      ...(listing.release ? { release: { record: listing.release, resolvedCommit } } : {})
    })
    if (!inspection.ok) {
      throw new Error(inspection.error)
    }
    const images = await cachePluginPreviewImages(imageCache, stagingDirectory, inspection.manifest)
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

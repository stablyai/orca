import { withPluginGitRuntime } from '../installation/plugin-git-runtime'
import { tmpdir } from 'node:os'
import type { PluginMarketplace } from '../../../shared/plugins/catalog/plugin-marketplace'
import { PLUGIN_IMAGE_MIME } from '../../../shared/plugins/images/plugin-image-format'
import {
  PLUGIN_IMAGE_RULES,
  type PluginImageKind
} from '../../../shared/plugins/images/plugin-image-fields'
import {
  PLUGIN_GIT_DOWNLOAD_TOO_LARGE,
  PluginGitFullDownloadRequired,
  readPluginGitCommit
} from '../installation/plugin-git-repository'
import type { PluginGitTreeEntry } from '../installation/plugin-git-tree'
import type { PluginImageCache } from '../media/plugin-image-cache'
import type { CheckedPluginImage } from '../media/plugin-image-read'
import {
  CATALOG_FETCH_ROUND_MAX_OBJECTS,
  listCatalogBlobs,
  listCatalogObjects,
  pluginGitFetchesBlobsOnDemand,
  readCatalogRound,
  type CatalogFile
} from './plugin-catalog-fetch-round'
import type {
  PluginMarketplaceCachedSnapshot,
  PluginMarketplaceRegisteredSource
} from './plugin-marketplace-store'
import { catalogsWithoutSingleImages } from './plugin-catalog-read-state'
import {
  catalogImageHeader,
  catalogImageMatches,
  createCatalogBufferMemo,
  type CatalogImage
} from './plugin-catalog-image-extraction'

// Room for the commit and its trees, which every read downloads before its blobs.
const CATALOG_TREES_MAX_BYTES = 16 * 1024 * 1024
// Why a pause: offline, every picture scrolled into view would otherwise start another Git read.
const CATALOG_READ_RETRY_MS = 30_000

export type CatalogImageSlot = { image: CatalogImage; kind: PluginImageKind }

/** Reads `limits`' paths from one catalog commit, each null when absent or over its byte limit;
 *  null when the catalog cannot serve single images (SSH, old Git, or a host refusing blob fetches). */
export type CatalogCommitReader = (
  url: string,
  commit: string,
  limits: ReadonlyMap<string, number>
) => Promise<Map<string, Buffer | null> | null>

const slotsByCatalog = new WeakMap<PluginMarketplace, Map<string, CatalogImageSlot>>()

/** The image a cached catalog lists under `sha256`; each parsed catalog is indexed once. */
export function findCatalogImage(
  marketplace: PluginMarketplace,
  sha256: string
): CatalogImageSlot | undefined {
  let slots = slotsByCatalog.get(marketplace)
  if (!slots) {
    const index = new Map<string, CatalogImageSlot>()
    const add = (image: CatalogImage | undefined, kind: PluginImageKind): void => {
      if (image && !index.has(image.sha256)) {
        index.set(image.sha256, { image, kind })
      }
    }
    for (const plugin of marketplace.plugins) {
      for (const { images } of plugin.releases ?? []) {
        add(images?.icon, 'icon')
        add(images?.cover, 'cover')
        for (const shot of images?.screenshots ?? []) {
          add(shot, 'screenshot')
        }
      }
    }
    slotsByCatalog.set(marketplace, index)
    slots = index
  }
  return slots.get(sha256)
}

type CatalogReadsState = { commit: string; failedAt: number; missing: Set<string> }

type QueuedImage = {
  slot: CatalogImageSlot
  result: PromiseWithResolvers<CheckedPluginImage | null>
}

/** Loads listed catalog images missing from the image cache when they are shown: those a refresh's
 *  image budget left unread, or the cache has since evicted. Each catalog commit runs one Git read at
 *  a time, and images asked for meanwhile share the next one. */
export class CatalogImageLoader {
  private readonly loading = new Map<string, Promise<CheckedPluginImage | null>>()
  private readonly queues = new Map<string, Map<string, QueuedImage>>()
  // Why one per catalog URL: a failed read is retried after a pause, and images a read found absent
  // or wrong are not read again until the listed commit changes; a removed catalog drops its entry.
  private readonly catalogs = new Map<string, CatalogReadsState>()

  constructor(
    private readonly cache: PluginImageCache | null,
    private readonly readCommit: CatalogCommitReader = readCatalogCommitBlobs
  ) {}

  /** The image the first of `listed` that lists `sha256` has, else null. */
  loadListed(
    listed: readonly {
      source: PluginMarketplaceRegisteredSource
      snapshot: PluginMarketplaceCachedSnapshot
    }[],
    sha256: string
  ): Promise<CheckedPluginImage | null> {
    const urls = new Set(listed.map(({ source }) => source.source.url))
    for (const url of this.catalogs.keys()) {
      if (!urls.has(url)) {
        this.catalogs.delete(url)
      }
    }
    for (const { source, snapshot } of listed) {
      const slot =
        snapshot.schemaVersion === 2 ? findCatalogImage(snapshot.marketplace, sha256) : undefined
      if (slot) {
        return this.load(source.source.url, snapshot.marketplaceCommit, slot)
      }
    }
    return Promise.resolve(null)
  }

  load(url: string, commit: string, slot: CatalogImageSlot): Promise<CheckedPluginImage | null> {
    const sha256 = slot.image.sha256
    const key = `${url}\0${commit}`
    const catalog = this.catalog(url, commit)
    if (
      catalogsWithoutSingleImages.has(url) ||
      catalog.missing.has(sha256) ||
      Date.now() - catalog.failedAt < CATALOG_READ_RETRY_MS
    ) {
      return Promise.resolve(null)
    }
    let loading = this.loading.get(sha256)
    if (!loading) {
      const result = Promise.withResolvers<CheckedPluginImage | null>()
      loading = result.promise.finally(() => this.loading.delete(sha256))
      this.loading.set(sha256, loading)
      const queue = this.queues.get(key)
      if (queue) {
        queue.set(sha256, { slot, result })
      } else {
        const started = new Map([[sha256, { slot, result }]])
        this.queues.set(key, started)
        void this.drain(url, commit, key, started)
      }
    }
    return loading
  }

  private catalog(url: string, commit: string): CatalogReadsState {
    let catalog = this.catalogs.get(url)
    if (catalog?.commit !== commit) {
      catalog = { commit, failedAt: catalog?.failedAt ?? -Infinity, missing: new Set() }
      this.catalogs.set(url, catalog)
    }
    return catalog
  }

  private async drain(
    url: string,
    commit: string,
    key: string,
    queue: Map<string, QueuedImage>
  ): Promise<void> {
    while (queue.size > 0) {
      const round = [...queue.values()].slice(0, CATALOG_FETCH_ROUND_MAX_OBJECTS)
      for (const { slot } of round) {
        queue.delete(slot.image.sha256)
      }
      const limits = new Map(
        round.map(({ slot }) => [slot.image.path, PLUGIN_IMAGE_RULES[slot.kind].maxBytes])
      )
      const files = await this.readCommit(url, commit, limits).catch(() => undefined)
      const catalog = this.catalog(url, commit)
      catalog.failedAt = files === undefined ? Date.now() : -Infinity
      if (files === null) {
        // Why also for refreshes: an unchanged one again restores this catalog's evicted images.
        catalogsWithoutSingleImages.add(url)
      }
      if (!files) {
        round.push(...queue.values())
        queue.clear()
      }
      const memo = createCatalogBufferMemo()
      await Promise.all(
        round.map(async ({ slot, result }) => {
          const bytes = files?.get(slot.image.path)
          if (!files || !bytes || !catalogImageMatches(slot.image, slot.kind, bytes, memo)) {
            if (files) {
              catalog.missing.add(slot.image.sha256)
            }
            result.resolve(null)
            return
          }
          // A cache failure only costs the next view a read; it must not fail this one.
          await this.cache?.put(bytes).catch(() => null)
          const info = catalogImageHeader(bytes, memo)
          result.resolve(
            typeof info === 'string' ? null : { bytes, mimeType: PLUGIN_IMAGE_MIME[info.format] }
          )
        })
      )
    }
    this.queues.delete(key)
  }
}

/** One blobless read of `commit`: its trees, then only the blobs at `limits`' paths. */
async function readCatalogCommitBlobs(
  url: string,
  commit: string,
  limits: ReadonlyMap<string, number>
): Promise<Map<string, Buffer | null> | null> {
  return withPluginGitRuntime(async () => {
    if (!(await pluginGitFetchesBlobsOnDemand(url))) {
      return null
    }
    const paths = [...limits.keys()]
    let maxDownloadBytes = CATALOG_TREES_MAX_BYTES
    for (const limit of limits.values()) {
      maxDownloadBytes += limit
    }
    const read = readPluginGitCommit(
      { url, ref: commit, workingDirectory: tmpdir(), maxDownloadBytes, blobless: true },
      async (repository, resolved, blobFetcher) => {
        // Why none, not a fallback: a host refusing the filter or blob fetches, or ignoring the filter,
        // keeps doing so, and one image never justifies downloading the whole catalog, again after each eviction.
        if (!blobFetcher) {
          return null
        }
        const objects = await listCatalogObjects(repository, resolved, paths)
        const refused = await blobFetcher
          .fetchObjects([...objects.values()].filter((object) => object !== null))
          .then(
            // Why: blobs already here mean the host ignored the filter and sent the whole catalog.
            (local) => local > 0,
            (error: unknown) => {
              if (error instanceof PluginGitFullDownloadRequired) {
                return true
              }
              throw error
            }
          )
        if (refused) {
          return null
        }
        const reads: Extract<PluginGitTreeEntry, { kind: 'blob' }>[] = []
        for (const [path, blob] of await listCatalogBlobs(repository, resolved, paths)) {
          if (blob && blob.size <= limits.get(path)!) {
            reads.push({ kind: 'blob', path, ...blob, executable: false })
          }
        }
        const files = new Map<string, CatalogFile>()
        const failed = new Set<string>()
        await readCatalogRound(repository, reads, files, failed)
        if (failed.size > 0) {
          throw new Error('could not read catalog images from Git')
        }
        return new Map(paths.map((path) => [path, files.get(path)?.bytes ?? null]))
      }
    )
    // Why none: this commit's download never shrinks, so it would overrun the cap on every retry.
    return read.then(
      ({ value }) => value,
      (error: unknown) => {
        if (error instanceof Error && error.message === PLUGIN_GIT_DOWNLOAD_TOO_LARGE) {
          return null
        }
        throw error
      }
    )
  })
}

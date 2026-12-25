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
// Small rounds, so pictures appear a few at a time and each holds little memory.
const CATALOG_IMAGE_ROUND_SIZE = 24
const CATALOG_SESSION_IMAGES_MAX_BYTES = 64 * 1024 * 1024
// Scrolling on reuses the open copy instead of downloading the catalog's trees again.
const CATALOG_SESSION_IDLE_MS = 30_000
// Why a pause: offline, every picture scrolled into view would otherwise start another Git read.
const CATALOG_READ_RETRY_MS = 30_000

export type CatalogImageSlot = { image: CatalogImage; kind: PluginImageKind }

/** Each of `limits`' paths, null when absent or over its byte limit. */
type CatalogBlobsReader = (
  limits: ReadonlyMap<string, number>
) => Promise<ReadonlyMap<string, Buffer | null>>

/** Opens one catalog commit for as long as `use` reads from it; false when the catalog cannot serve
 *  single images (SSH, old Git, or a host refusing blob fetches). */
export type CatalogCommitOpener = (
  url: string,
  commit: string,
  use: (read: CatalogBlobsReader) => Promise<void>
) => Promise<boolean>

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

/** Images waiting on one catalog commit, and what wakes its open copy when another is added. */
type CatalogQueue = { images: Map<string, QueuedImage>; wake: () => void }

/** Loads listed catalog images missing from the image cache when they are shown. Each catalog commit
 *  is opened once and read in small rounds, newest requests first, until none come for a while. */
export class CatalogImageLoader {
  private readonly loading = new Map<string, Promise<CheckedPluginImage | null>>()
  private readonly queues = new Map<string, CatalogQueue>()
  // Why one per catalog URL: a failed read is retried after a pause, and images a read found absent
  // or wrong are not read again until the listed commit changes; a removed catalog drops its entry.
  private readonly catalogs = new Map<string, CatalogReadsState>()

  constructor(
    private readonly cache: PluginImageCache | null,
    private readonly openCommit: CatalogCommitOpener = openCatalogCommit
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
        queue.images.set(sha256, { slot, result })
        queue.wake()
      } else {
        const started = { images: new Map([[sha256, { slot, result }]]), wake: () => {} }
        this.queues.set(key, started)
        void this.serve(url, commit, key, started)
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

  private async serve(
    url: string,
    commit: string,
    key: string,
    queue: CatalogQueue
  ): Promise<void> {
    while (queue.images.size > 0) {
      const served = await this.openCommit(url, commit, (read) =>
        this.serveRounds(url, commit, queue, read)
      ).catch(() => undefined)
      if (served === false) {
        // Why also for refreshes: an unchanged one again restores this catalog's evicted images.
        catalogsWithoutSingleImages.add(url)
      }
      if (!served) {
        this.catalog(url, commit).failedAt = Date.now()
        for (const { result } of queue.images.values()) {
          result.resolve(null)
        }
        queue.images.clear()
      }
    }
    this.queues.delete(key)
  }

  /** Reads queued images until none arrive for a while or this copy holds enough of them. */
  private async serveRounds(
    url: string,
    commit: string,
    queue: CatalogQueue,
    read: CatalogBlobsReader
  ): Promise<void> {
    let sessionBytes = 0
    while (queue.images.size > 0 || (await waitForImage(queue))) {
      // Why newest first: those are on screen; earlier ones may have scrolled away.
      const round = [...queue.images.values()].slice(-CATALOG_IMAGE_ROUND_SIZE)
      const limits = new Map(
        round.map(({ slot }) => [slot.image.path, PLUGIN_IMAGE_RULES[slot.kind].maxBytes])
      )
      for (const limit of limits.values()) {
        sessionBytes += limit
      }
      if (sessionBytes > CATALOG_SESSION_IMAGES_MAX_BYTES) {
        return
      }
      const files = await read(limits)
      const catalog = this.catalog(url, commit)
      catalog.failedAt = -Infinity
      const memo = createCatalogBufferMemo()
      await Promise.all(
        round.map(async ({ slot, result }) => {
          queue.images.delete(slot.image.sha256)
          const bytes = files.get(slot.image.path)
          if (!bytes || !catalogImageMatches(slot.image, slot.kind, bytes, memo)) {
            catalog.missing.add(slot.image.sha256)
            result.resolve(null)
            return
          }
          sessionBytes -= PLUGIN_IMAGE_RULES[slot.kind].maxBytes - bytes.byteLength
          // A cache failure only costs the next view a read; it must not fail this one.
          await this.cache?.put(bytes).catch(() => null)
          const info = catalogImageHeader(bytes, memo)
          result.resolve(
            typeof info === 'string' ? null : { bytes, mimeType: PLUGIN_IMAGE_MIME[info.format] }
          )
        })
      )
    }
  }
}

/** Whether an image was queued before the idle time ran out. */
function waitForImage(queue: CatalogQueue): Promise<boolean> {
  return new Promise((resolve) => {
    const finish = (queued: boolean): void => {
      clearTimeout(timer)
      queue.wake = () => {}
      resolve(queued)
    }
    const timer = setTimeout(() => finish(false), CATALOG_SESSION_IDLE_MS)
    timer.unref()
    queue.wake = () => finish(true)
  })
}

/** One blobless copy of `commit`: its trees, then only the blobs `use` asks for. */
async function openCatalogCommit(
  url: string,
  commit: string,
  use: (read: CatalogBlobsReader) => Promise<void>
): Promise<boolean> {
  if (!(await pluginGitFetchesBlobsOnDemand(url))) {
    return false
  }
  const opened = readPluginGitCommit(
    {
      url,
      ref: commit,
      workingDirectory: tmpdir(),
      maxDownloadBytes: CATALOG_TREES_MAX_BYTES + CATALOG_SESSION_IMAGES_MAX_BYTES,
      blobless: true
    },
    async (repository, resolved, blobFetcher) => {
      // Why none, not a fallback: a host refusing the filter or blob fetches, or ignoring the filter,
      // keeps doing so, and one image never justifies downloading the whole catalog, again after each eviction.
      if (!blobFetcher) {
        return false
      }
      let fetched = false
      let refused = false
      await use(async (limits) => {
        const paths = [...limits.keys()]
        const objects = await listCatalogObjects(repository, resolved, paths)
        const wanted = [...objects.values()].filter((object) => object !== null)
        try {
          const local = await blobFetcher.fetchObjects(wanted)
          // Why only the first: blobs here before any fetch mean the host ignored the filter and sent all.
          refused = !fetched && local > 0
          fetched ||= wanted.length > 0
        } catch (error) {
          refused = error instanceof PluginGitFullDownloadRequired
          throw error
        }
        if (refused) {
          throw new PluginGitFullDownloadRequired()
        }
        return readCatalogBlobs(repository, resolved, limits)
      }).catch((error: unknown) => {
        if (!refused) {
          throw error
        }
      })
      return !refused
    }
  )
  // Why false: this commit's download never shrinks, so it would overrun the cap on every retry.
  return opened.then(
    ({ value }) => value,
    (error: unknown) => {
      if (error instanceof Error && error.message === PLUGIN_GIT_DOWNLOAD_TOO_LARGE) {
        return false
      }
      throw error
    }
  )
}

async function readCatalogBlobs(
  repository: string,
  commit: string,
  limits: ReadonlyMap<string, number>
): Promise<Map<string, Buffer | null>> {
  const paths = [...limits.keys()]
  const reads: Extract<PluginGitTreeEntry, { kind: 'blob' }>[] = []
  for (const [path, blob] of await listCatalogBlobs(repository, commit, paths)) {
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

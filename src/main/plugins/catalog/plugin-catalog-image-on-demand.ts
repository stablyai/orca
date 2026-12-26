import type { PluginMarketplace } from '../../../shared/plugins/catalog/plugin-marketplace'
import { PLUGIN_IMAGE_MIME } from '../../../shared/plugins/images/plugin-image-format'
import {
  PLUGIN_IMAGE_RULES,
  type PluginImageKind
} from '../../../shared/plugins/images/plugin-image-fields'
import type { PluginImageCache } from '../media/plugin-image-cache'
import type { CheckedPluginImage } from '../media/plugin-image-read'
import type {
  PluginMarketplaceCachedSnapshot,
  PluginMarketplaceRegisteredSource
} from './plugin-marketplace-store'
import {
  CATALOG_COPY_IMAGES_MAX_BYTES,
  openCatalogCommit,
  type CatalogBlobsReader,
  type CatalogCommitOpener
} from './plugin-catalog-commit-copy'
import { catalogsWithoutSingleImages } from './plugin-catalog-read-state'
import {
  catalogImageHeader,
  catalogImageMatches,
  createCatalogBufferMemo,
  type CatalogImage
} from './plugin-catalog-image-extraction'

// Small rounds, so pictures appear a few at a time and each holds little memory.
const CATALOG_IMAGE_ROUND_SIZE = 24
// Scrolling on reuses the open copy instead of downloading the catalog's trees again.
const CATALOG_SESSION_IDLE_MS = 30_000
// Why a pause: offline, every picture scrolled into view would otherwise start another Git read.
const CATALOG_READ_RETRY_MS = 30_000

export type CatalogImageSlot = { image: CatalogImage; kind: PluginImageKind }

const slotsByCatalog = new WeakMap<PluginMarketplace, Map<string, Map<string, CatalogImageSlot>>>()

/** Every place a cached catalog lists `sha256`; each parsed catalog is indexed once. */
function findCatalogImages(
  marketplace: PluginMarketplace,
  sha256: string
): Iterable<CatalogImageSlot> {
  let slots = slotsByCatalog.get(marketplace)
  if (!slots) {
    const index = new Map<string, Map<string, CatalogImageSlot>>()
    const add = (image: CatalogImage | undefined, kind: PluginImageKind): void => {
      if (!image) {
        return
      }
      const slot = { image, kind }
      const known = index.get(image.sha256)
      if (known) {
        known.set(slotKey(slot), slot)
      } else {
        index.set(image.sha256, new Map([[slotKey(slot), slot]]))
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
  return slots.get(sha256)?.values() ?? []
}

function slotKey({ image, kind }: CatalogImageSlot): string {
  return `${kind}\0${image.sha256}\0${image.width}x${image.height}\0${image.path}`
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

  /** The first readable listing of `sha256`: one plugin's or catalog's bad entry can't hide another's. */
  async loadListed(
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
      if (snapshot.schemaVersion !== 2) {
        continue
      }
      for (const slot of findCatalogImages(snapshot.marketplace, sha256)) {
        const image = await this.load(source.source.url, snapshot.marketplaceCommit, slot)
        if (image) {
          return image
        }
      }
    }
    return null
  }

  load(url: string, commit: string, slot: CatalogImageSlot): Promise<CheckedPluginImage | null> {
    const imageKey = slotKey(slot)
    const key = `${url}\0${commit}`
    const loadingKey = `${key}\0${imageKey}`
    const catalog = this.catalog(url, commit)
    if (
      catalogsWithoutSingleImages.has(url) ||
      catalog.missing.has(imageKey) ||
      Date.now() - catalog.failedAt < CATALOG_READ_RETRY_MS
    ) {
      return Promise.resolve(null)
    }
    let loading = this.loading.get(loadingKey)
    if (!loading) {
      const result = Promise.withResolvers<CheckedPluginImage | null>()
      loading = result.promise.finally(() => this.loading.delete(loadingKey))
      this.loading.set(loadingKey, loading)
      const queue = this.queues.get(key)
      if (queue) {
        queue.images.set(imageKey, { slot, result })
        queue.wake()
      } else {
        const started = { images: new Map([[imageKey, { slot, result }]]), wake: () => {} }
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

  /** Reads queued images until none arrive for a while or this copy holds enough of them; false
   *  when the host refuses. */
  private async serveRounds(
    url: string,
    commit: string,
    queue: CatalogQueue,
    read: CatalogBlobsReader
  ): Promise<boolean> {
    let sessionBytes = 0
    while (queue.images.size > 0 || (await waitForImage(queue))) {
      // Why newest first: those are on screen; earlier ones may have scrolled away.
      const round = [...queue.images.values()].slice(-CATALOG_IMAGE_ROUND_SIZE)
      const limits = new Map<string, number>()
      let roundMaxBytes = 0
      for (const { slot } of round) {
        const { maxBytes } = PLUGIN_IMAGE_RULES[slot.kind]
        limits.set(slot.image.path, Math.max(limits.get(slot.image.path) ?? 0, maxBytes))
        roundMaxBytes += maxBytes
      }
      if (sessionBytes + roundMaxBytes > CATALOG_COPY_IMAGES_MAX_BYTES) {
        return true
      }
      const loaded = await read(limits)
      if (!loaded) {
        return false
      }
      const { files, blobBytes } = loaded
      sessionBytes += blobBytes
      const catalog = this.catalog(url, commit)
      catalog.failedAt = -Infinity
      const memo = createCatalogBufferMemo()
      await Promise.all(
        round.map(async ({ slot, result }) => {
          queue.images.delete(slotKey(slot))
          const bytes = files.get(slot.image.path)
          if (!bytes || !catalogImageMatches(slot.image, slot.kind, bytes, memo)) {
            catalog.missing.add(slotKey(slot))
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
    return true
  }
}

/** Whether an image was queued before the idle time ran out. */
function waitForImage(queue: CatalogQueue): Promise<boolean> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, CATALOG_SESSION_IDLE_MS, false)
    timer.unref()
    queue.wake = () => {
      clearTimeout(timer)
      resolve(true)
    }
  })
}

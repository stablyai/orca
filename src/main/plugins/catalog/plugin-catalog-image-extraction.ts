import { yieldToEventLoop } from '#shared/concurrency/event-loop-yield'
import { withValidatedMarketplaceImages } from '#shared/plugins/catalog/plugin-catalog'
import {
  readPluginImageHeader,
  type PluginImageInfo
} from '#shared/plugins/images/plugin-image-format'
import {
  PLUGIN_IMAGE_RULES,
  pluginCatalogImagesSchema,
  pluginImageRuleError,
  type PluginCatalogImages,
  type PluginImageKind
} from '#shared/plugins/images/plugin-image-fields'
import type {
  PluginMarketplace,
  PluginMarketplaceEntry
} from '#shared/plugins/catalog/plugin-marketplace'
import { sha256Hex } from '../media/plugin-image-cache'

// Why a catalog-wide cap: a large catalog must not turn one refresh into an unbounded download.
const CATALOG_IMAGES_MAX_BYTES = 64 * 1024 * 1024
const IMAGE_EXTRACTION_SLICE_BUDGET_MS = 8

export type CatalogImage = NonNullable<PluginCatalogImages['cover']>

export type CatalogBlobReader = (
  path: string,
  maxBytes: number,
  expectedSha256?: string
) => Promise<Buffer | null>

/** What one fetch learned about buffers its reader hands out again, so repeated extraction passes
 *  hash, scan and parse each one once. */
export type CatalogBufferMemo = {
  digests: WeakMap<Uint8Array, string>
  headers: WeakMap<Uint8Array, PluginImageInfo | string>
  manifests: WeakMap<Uint8Array, unknown>
}

export function createCatalogBufferMemo(): CatalogBufferMemo {
  return { digests: new WeakMap(), headers: new WeakMap(), manifests: new WeakMap() }
}

/** Gives an entry images before they are checked, with a reader for the bytes it already read. */
export type CatalogEntryImageFill = (
  entry: PluginMarketplaceEntry,
  readBlob: CatalogBlobReader,
  remainingBudget: number
) => Promise<{ entry: PluginMarketplaceEntry; readBlob: CatalogBlobReader }>

/** Reads every image a catalog references from the catalog repository at its commit, keeps the
 *  ones whose bytes match their hash, size and format, and drops the rest from the listing.
 *  With `deferUnread`, an unread image stays listed to be fetched and checked when shown. */
export async function extractCatalogImages(
  marketplace: PluginMarketplace,
  readBlob: CatalogBlobReader,
  fill?: CatalogEntryImageFill,
  memo: CatalogBufferMemo = createCatalogBufferMemo(),
  deferUnread = false
): Promise<{ marketplace: PluginMarketplace; images: Buffer[] }> {
  const verified = new Map<string, Buffer>()
  const rejected = new Set<string>()
  const deferred = new Set<string>()
  let budget = CATALOG_IMAGES_MAX_BYTES
  const check = async (
    image: CatalogImage,
    kind: PluginImageKind,
    read: CatalogBlobReader
  ): Promise<boolean> => {
    const cached = verified.get(image.sha256)
    if (cached) {
      return catalogImageMatches(image, kind, cached, memo)
    }
    const deferralKey = `${kind}:${image.sha256}:${image.width}x${image.height}`
    if (deferred.has(deferralKey)) {
      return true
    }
    const rejectionKey = `${deferralKey}:${image.path}`
    if (rejected.has(rejectionKey)) {
      return false
    }
    const maxBytes = Math.min(PLUGIN_IMAGE_RULES[kind].maxBytes, budget)
    const bytes =
      maxBytes > 0 ? await read(image.path, maxBytes, image.sha256).catch(() => null) : null
    if (bytes && catalogImageMatches(image, kind, bytes, memo)) {
      budget -= bytes.byteLength
      verified.set(image.sha256, bytes)
      return true
    }
    if (!bytes && deferUnread) {
      deferred.add(deferralKey)
      return true
    }
    rejected.add(rejectionKey)
    return false
  }
  const keep = async (
    images: PluginCatalogImages,
    read: CatalogBlobReader
  ): Promise<PluginCatalogImages | undefined> => {
    const icon = images.icon && (await check(images.icon, 'icon', read)) ? images.icon : undefined
    const cover =
      images.cover && (await check(images.cover, 'cover', read)) ? images.cover : undefined
    const inputShots = images.screenshots ?? []
    const screenshots: CatalogImage[] = []
    for (const shot of inputShots) {
      if (await check(shot, 'screenshot', read)) {
        screenshots.push(shot)
      }
    }
    if (!icon && !cover && screenshots.length === 0) {
      return undefined
    }
    const hasEmptyScreenshots = images.screenshots !== undefined && images.screenshots.length === 0
    if (
      icon === images.icon &&
      cover === images.cover &&
      screenshots.length === inputShots.length &&
      !hasEmptyScreenshots
    ) {
      return images
    }
    return {
      ...(icon ? { icon } : {}),
      ...(cover ? { cover } : {}),
      ...(screenshots.length ? { screenshots } : {})
    }
  }
  const releaseImagesByPlugin: (readonly (PluginCatalogImages | undefined)[] | undefined)[] = []
  let sliceStart = performance.now()
  for (const [index, listed] of marketplace.plugins.entries()) {
    const { entry: filled, readBlob: read } =
      fill && budget > 0 ? await fill(listed, readBlob, budget) : { entry: listed, readBlob }
    if (!listed.releases) {
      releaseImagesByPlugin.push(undefined)
    } else {
      const releaseImages: (PluginCatalogImages | undefined)[] = []
      for (const [releaseIndex, listedRelease] of listed.releases.entries()) {
        const filledImages = filled.releases?.[releaseIndex]?.images
        let candidateImages: PluginCatalogImages | undefined
        if (filledImages === listedRelease.images) {
          candidateImages = listedRelease.images
        } else if (filledImages !== undefined) {
          const checked = pluginCatalogImagesSchema.safeParse(filledImages)
          candidateImages = checked.success ? checked.data : undefined
        }
        releaseImages.push(candidateImages ? await keep(candidateImages, read) : undefined)
      }
      releaseImagesByPlugin.push(releaseImages)
    }
    if (
      index + 1 < marketplace.plugins.length &&
      performance.now() - sliceStart >= IMAGE_EXTRACTION_SLICE_BUDGET_MS
    ) {
      await yieldToEventLoop()
      sliceStart = performance.now()
    }
  }
  const nextMarketplace = await withValidatedMarketplaceImages(marketplace, releaseImagesByPlugin)
  return { marketplace: nextMarketplace, images: [...verified.values()] }
}

/** Whether bytes are the declared image: its hash, dimensions and its kind's format and size. */
export function catalogImageMatches(
  image: CatalogImage,
  kind: PluginImageKind,
  bytes: Uint8Array,
  memo?: CatalogBufferMemo
): boolean {
  const info = catalogImageHeader(bytes, memo)
  return (
    typeof info !== 'string' &&
    catalogImageDigest(bytes, memo) === image.sha256 &&
    info.width === image.width &&
    info.height === image.height &&
    pluginImageRuleError(kind, info, bytes.byteLength) === null
  )
}

/** sha256 of bytes, remembered per buffer when a pass-spanning memo is supplied. */
export function catalogImageDigest(bytes: Uint8Array, memo: CatalogBufferMemo | undefined): string {
  let digest = memo?.digests.get(bytes)
  if (digest === undefined) {
    digest = sha256Hex(bytes)
    memo?.digests.set(bytes, digest)
  }
  return digest
}

/** Image header of bytes, remembered per buffer like its digest. */
export function catalogImageHeader(
  bytes: Uint8Array,
  memo: CatalogBufferMemo | undefined
): PluginImageInfo | string {
  let info = memo?.headers.get(bytes)
  if (info === undefined) {
    info = readPluginImageHeader(bytes)
    memo?.headers.set(bytes, info)
  }
  return info
}

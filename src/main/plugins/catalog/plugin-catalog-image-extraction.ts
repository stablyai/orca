import type { PluginCatalogRelease } from '../../../shared/plugins/catalog/plugin-catalog-release'
import {
  readPluginImageHeader,
  type PluginImageInfo
} from '../../../shared/plugins/images/plugin-image-format'
import {
  PLUGIN_IMAGE_RULES,
  pluginImageRuleError,
  type PluginCatalogImages,
  type PluginImageKind
} from '../../../shared/plugins/images/plugin-image-fields'
import type {
  PluginMarketplace,
  PluginMarketplaceEntry
} from '../../../shared/plugins/catalog/plugin-marketplace'
import { sha256Hex } from '../media/plugin-image-cache'

// Why a catalog-wide cap: a large catalog must not turn one refresh into an unbounded download.
const CATALOG_IMAGES_MAX_BYTES = 64 * 1024 * 1024

type CatalogImage = NonNullable<PluginCatalogImages['cover']>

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
  readBlob: CatalogBlobReader
) => Promise<{ entry: PluginMarketplaceEntry; readBlob: CatalogBlobReader }>

type ImageUse = {
  plugin: number
  release: number
  kind: PluginImageKind
  image: CatalogImage
  read: CatalogBlobReader
}

/** Lower spends the budget first: what a card shows (icon, cover) before what only a plugin page
 *  shows (screenshots), and the newest release, which a card usually offers, before older ones. */
function budgetTier({ kind, release }: ImageUse): number {
  return (kind === 'screenshot' ? 2 : 0) + (release === 0 ? 0 : 1)
}

/** Reads every image a catalog references from the catalog repository at its commit, keeps the
 *  ones whose bytes match their hash, size and format, and drops the rest from the listing. */
export async function extractCatalogImages(
  marketplace: PluginMarketplace,
  readBlob: CatalogBlobReader,
  fill?: CatalogEntryImageFill,
  memo?: CatalogBufferMemo
): Promise<{ marketplace: PluginMarketplace; images: Buffer[] }> {
  const verified = new Map<string, Buffer>()
  const rejected = new Set<string>()
  let budget = CATALOG_IMAGES_MAX_BYTES
  const check = async ({ image, kind, read }: ImageUse): Promise<boolean> => {
    if (verified.has(image.sha256)) {
      return true
    }
    if (rejected.has(image.sha256)) {
      return false
    }
    const maxBytes = Math.min(PLUGIN_IMAGE_RULES[kind].maxBytes, budget)
    const bytes =
      maxBytes > 0 ? await read(image.path, maxBytes, image.sha256).catch(() => null) : null
    const info = bytes ? catalogImageHeader(bytes, memo) : 'missing'
    const ok =
      bytes !== null &&
      typeof info !== 'string' &&
      catalogImageDigest(bytes, memo) === image.sha256 &&
      info.width === image.width &&
      info.height === image.height &&
      pluginImageRuleError(kind, info, bytes.byteLength) === null
    if (ok && bytes) {
      budget -= bytes.byteLength
      verified.set(image.sha256, bytes)
    } else {
      rejected.add(image.sha256)
    }
    return ok
  }
  // Why the fill is not budgeted: it only declares images, so a catalog's later monorepo plugins
  // get their covers declared too; every declared image is then checked against the budget below.
  const entries: PluginMarketplaceEntry[] = []
  const uses: ImageUse[] = []
  for (const listed of marketplace.plugins) {
    const { entry, readBlob: read } = fill
      ? await fill(listed, readBlob)
      : { entry: listed, readBlob }
    entries.push(entry)
    entry.releases?.forEach(({ images }, release) => {
      const plugin = entries.length - 1
      const use = (kind: PluginImageKind, image: CatalogImage | undefined): void => {
        if (image) {
          uses.push({ plugin, release, kind, image, read })
        }
      }
      use('icon', images?.icon)
      use('cover', images?.cover)
      for (const shot of images?.screenshots ?? []) {
        use('screenshot', shot)
      }
    })
  }
  // Why covers first: in catalog order, a catalog past the budget spent it on early plugins'
  // screenshots and later cards showed no cover. Array sort is stable, so ties keep catalog order.
  const kept = new Set<ImageUse>()
  for (const use of [...uses].sort((left, right) => budgetTier(left) - budgetTier(right))) {
    if (await check(use)) {
      kept.add(use)
    }
  }
  const keptImages = new Map<string, PluginCatalogImages>()
  for (const use of uses) {
    if (!kept.has(use)) {
      continue
    }
    const key = `${use.plugin}:${use.release}`
    const images = keptImages.get(key) ?? {}
    if (use.kind === 'screenshot') {
      images.screenshots = [...(images.screenshots ?? []), use.image]
    } else {
      images[use.kind === 'icon' ? 'icon' : 'cover'] = use.image
    }
    keptImages.set(key, images)
  }
  const plugins = entries.map((entry, plugin) =>
    entry.releases
      ? {
          ...entry,
          releases: entry.releases.map((release, index): PluginCatalogRelease => {
            if (!release.images) {
              return release
            }
            const { images: _declared, ...rest } = release
            const images = keptImages.get(`${plugin}:${index}`)
            return images ? { ...rest, images } : rest
          })
        }
      : entry
  )
  return { marketplace: { ...marketplace, plugins }, images: [...verified.values()] }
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

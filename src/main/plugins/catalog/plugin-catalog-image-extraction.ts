import type { PluginCatalogRelease } from '../../../shared/plugins/catalog/plugin-catalog-release'
import {
  readPluginImageHeader,
  type PluginImageInfo
} from '../../../shared/plugins/images/plugin-image-format'
import {
  PLUGIN_IMAGE_RULES,
  pluginImageRuleError,
  type PluginCatalogImages
} from '../../../shared/plugins/images/plugin-image-fields'
import type {
  PluginMarketplace,
  PluginMarketplaceEntry
} from '../../../shared/plugins/catalog/plugin-marketplace'
import type { ManifestImageReference } from '../../../shared/plugins/images/plugin-manifest-catalog-images'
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

/** Names images for an entry that declares none, such as a monorepo plugin's manifest images;
 *  it reads no image, so extraction reads each one only when the budget reaches it. */
export type CatalogEntryImageDiscovery = (
  entry: PluginMarketplaceEntry,
  readBlob: CatalogBlobReader
) => Promise<readonly ManifestImageReference[] | null>

type ImageUse = {
  plugin: number
  release: number
  kind: ManifestImageReference['kind']
  path: string
  /** Set for a catalog declaration; absent for a discovered image, built once its bytes check out. */
  declared?: CatalogImage
  alt: string
}

/** Lower spends the budget first: icons, which are small and on every card, then covers, then
 *  screenshots, which only a plugin page shows; within each kind the newest release, which a card
 *  usually offers, before older ones. */
function budgetTier({ kind, release }: ImageUse): number {
  const rank = kind === 'icon' ? 0 : kind === 'cover' ? 1 : 2
  return rank * 2 + (release === 0 ? 0 : 1)
}

/** Reads every image a catalog references from the catalog repository at its commit, keeps the
 *  ones whose bytes match their hash, size and format, and drops the rest from the listing. */
export async function extractCatalogImages(
  marketplace: PluginMarketplace,
  readBlob: CatalogBlobReader,
  discover?: CatalogEntryImageDiscovery,
  memo?: CatalogBufferMemo
): Promise<{ marketplace: PluginMarketplace; images: Buffer[] }> {
  const verified = new Map<string, Buffer>()
  /** sha256 of the kept bytes at each catalog path; one commit holds one object per path. */
  const verifiedPaths = new Map<string, string>()
  /** Bytes that failed, by kind, path and hash: the same bytes can fail one kind's rules and pass
   *  another's. A mismatch with a declared size is not recorded, since another declaration of the
   *  same bytes can state it correctly. */
  const rejected = new Set<string>()
  let budget = CATALOG_IMAGES_MAX_BYTES
  const check = async ({ kind, path, declared, alt }: ImageUse): Promise<CatalogImage | null> => {
    const rejectKey = declared ? `${kind}:${path}:${declared.sha256}` : undefined
    if (rejectKey !== undefined && rejected.has(rejectKey)) {
      return null
    }
    // Why reuse kept bytes first: bytes another listing already kept cost no budget, so a shared
    // image must not be dropped just because what is left is smaller than it. They are still
    // checked below against this listing's kind and declared size.
    const pathSha = verifiedPaths.get(path)
    const keptSha = declared && verified.has(declared.sha256) ? declared.sha256 : pathSha
    const kept = keptSha === undefined ? undefined : verified.get(keptSha)
    // Why the remaining budget caps every other read: a discovered image is read here, not ahead
    // of selection, so discovery asks for no image the budget could no longer keep.
    const maxBytes = Math.min(PLUGIN_IMAGE_RULES[kind].maxBytes, budget)
    const bytes =
      kept ??
      (maxBytes > 0 ? await readBlob(path, maxBytes, declared?.sha256).catch(() => null) : null)
    const info = bytes ? catalogImageHeader(bytes, memo) : 'missing'
    const sha256 = kept ? keptSha : bytes ? catalogImageDigest(bytes, memo) : null
    const image =
      bytes && sha256 && typeof info !== 'string'
        ? (declared ?? { path, alt, sha256, width: info.width, height: info.height })
        : null
    const bytesOk =
      image !== null &&
      bytes !== null &&
      typeof info !== 'string' &&
      sha256 === image.sha256 &&
      pluginImageRuleError(kind, info, bytes.byteLength) === null
    const ok = bytesOk && info.width === image.width && info.height === image.height
    if (ok && image && bytes && !verified.has(image.sha256)) {
      budget -= bytes.byteLength
      verified.set(image.sha256, bytes)
    }
    // Why only bytes read from this path: bytes reused by hash say nothing about what the path
    // holds, so a later discovered use of it must read it.
    if (ok && image && (kept === undefined || keptSha === pathSha)) {
      verifiedPaths.set(path, image.sha256)
    } else if (!bytesOk && rejectKey !== undefined) {
      rejected.add(rejectKey)
    }
    return ok ? image : null
  }
  const uses: ImageUse[] = []
  for (const [plugin, entry] of marketplace.plugins.entries()) {
    const discovered = discover ? await discover(entry, readBlob) : null
    for (const reference of discovered ?? []) {
      uses.push({ plugin, release: 0, ...reference })
    }
    entry.releases?.forEach(({ images }, release) => {
      const use = (kind: ImageUse['kind'], image: CatalogImage | undefined): void => {
        if (image) {
          uses.push({ plugin, release, kind, path: image.path, declared: image, alt: image.alt })
        }
      }
      use('icon', images?.icon)
      use('cover', images?.cover)
      for (const shot of images?.screenshots ?? []) {
        use('screenshot', shot)
      }
    })
  }
  // Why by tier: in catalog order, a catalog past the budget spent it on early plugins' screenshots
  // and later cards showed no icon or cover. Array sort is stable, so ties keep catalog order.
  const kept = new Map<ImageUse, CatalogImage>()
  for (const use of [...uses].sort((left, right) => budgetTier(left) - budgetTier(right))) {
    const image = await check(use)
    if (image) {
      kept.set(use, image)
    }
  }
  const keptImages = new Map<string, PluginCatalogImages>()
  for (const use of uses) {
    const image = kept.get(use)
    if (!image) {
      continue
    }
    const key = `${use.plugin}:${use.release}`
    const images = keptImages.get(key) ?? {}
    if (use.kind === 'screenshot') {
      images.screenshots = [...(images.screenshots ?? []), image]
    } else {
      images[use.kind] = image
    }
    keptImages.set(key, images)
  }
  const plugins = marketplace.plugins.map((entry, plugin) =>
    entry.releases
      ? {
          ...entry,
          releases: entry.releases.map((release, index): PluginCatalogRelease => {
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

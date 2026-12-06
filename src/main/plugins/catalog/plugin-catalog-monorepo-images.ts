import {
  isSameGitRepository,
  type PluginMarketplaceEntry
} from '../../../shared/plugins/catalog/plugin-marketplace'
import {
  manifestImageReferences,
  type ManifestImageReference
} from '../../../shared/plugins/images/plugin-manifest-catalog-images'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import type { CatalogBlobReader, CatalogBufferMemo } from './plugin-catalog-image-extraction'

const MANIFEST_MAX_BYTES = 256 * 1024

/**
 * A catalog that keeps its plugins in its own repository already holds their images, so a newest
 * release listed without `images` borrows the ones its manifest names at the catalog commit. Only
 * the manifest is read here; extraction reads each named image when the catalog budget reaches it,
 * so discovery asks for no image the budget could no longer keep.
 */
export async function monorepoImageReferences(
  entry: PluginMarketplaceEntry,
  catalogUrl: string,
  readBlob: CatalogBlobReader,
  memo?: CatalogBufferMemo
): Promise<ManifestImageReference[] | null> {
  const newest = entry.releases?.[0]
  const prefix = entry.source.path
  if (!newest || newest.images || !prefix || !isSameGitRepository(entry.source.url, catalogUrl)) {
    return null
  }
  const manifestBytes = await readBlob(`${prefix}/orca-plugin.json`, MANIFEST_MAX_BYTES).catch(
    () => null
  )
  return manifestBytes
    ? manifestImageReferences(parseManifest(manifestBytes, memo?.manifests), prefix)
    : null
}

/** Batched catalog reads rerun extraction over the same buffers; parse each manifest once. */
function parseManifest(bytes: Buffer, manifests?: WeakMap<Uint8Array, unknown>): unknown {
  if (manifests?.has(bytes)) {
    return manifests.get(bytes)
  }
  let manifest: unknown = null
  try {
    manifest = parseJsonWithoutByteOrderMark(bytes.toString('utf8'))
  } catch {
    manifest = null
  }
  manifests?.set(bytes, manifest)
  return manifest
}

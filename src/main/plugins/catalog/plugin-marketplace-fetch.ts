import { tmpdir } from 'node:os'
import {
  PLUGIN_MARKETPLACE_FILENAME,
  pluginMarketplaceSchema,
  type PluginMarketplace
} from '../../../shared/plugins/catalog/plugin-marketplace'
import {
  PLUGIN_CATALOG_FILENAME,
  pluginCatalogSchema,
  pluginCatalogVersionError
} from '../../../shared/plugins/catalog/plugin-catalog'
import { formatPluginSchemaIssues } from '../../../shared/plugins/manifest/plugin-schema-issues'
import { parseJsonWithoutByteOrderMark } from '../../../shared/text/byte-order-mark'
import { gitExecFileAsyncBuffer } from '../../git/command-runner/git-exec-file'
import { isMaxBufferOverflowError } from '../../git/command-runner/process-capture/max-buffer-overflow'
import {
  extractBatchedMarketplaceImages,
  loadCatalogFiles,
  type CatalogLoadState
} from './plugin-catalog-batched-images'
import {
  createCatalogBufferMemo,
  extractCatalogImages,
  type CatalogBlobReader
} from './plugin-catalog-image-extraction'
import { fillMonorepoReleaseImages } from './plugin-catalog-monorepo-images'
import {
  catalogGitOptions,
  listCatalogObjects,
  pluginGitFetchesBlobsOnDemand
} from './plugin-catalog-fetch-round'
import { resolvePluginGitRefCommit } from '../installation/plugin-git-ref-resolution'
import {
  catalogLoadsImagesOnDemand,
  catalogReads,
  catalogsWithoutSingleImages
} from './plugin-catalog-read-state'
import {
  PluginGitFullDownloadRequired,
  readPluginGitCommit
} from '../installation/plugin-git-repository'
import type { PluginGitObjectFetcher } from '../installation/plugin-git-tree'
import type { PluginImageCache } from '../media/plugin-image-cache'
import {
  allSnapshotImagesCached,
  validateMarketplaceProvenance
} from './plugin-marketplace-provenance'
import type {
  PluginMarketplaceCachedSnapshot,
  PluginMarketplaceRegisteredSource
} from './plugin-marketplace-store'

const MARKETPLACE_INDEX_MAX_BYTES = 16 * 1024 * 1024
// Why its own cap: a catalog repository may hold far more than one plugin, and only its index is read.
const MARKETPLACE_DOWNLOAD_MAX_BYTES = 512 * 1024 * 1024
const CATALOG_INDEX_FILENAMES = [PLUGIN_CATALOG_FILENAME, PLUGIN_MARKETPLACE_FILENAME]

export type PluginMarketplaceFetchResult = {
  marketplaceCommit: string
  marketplace: PluginMarketplace
  /** Verified images still to cache after incremental writes. */
  images?: Buffer[]
}

export type FetchPluginMarketplaceOptions = {
  /** Current cached snapshot; lets an unchanged remote commit skip cloning. */
  cachedSnapshot?: PluginMarketplaceCachedSnapshot | null
  /** Reuses verified images and accepts completed batches before the next fetch. */
  imageCache?: PluginImageCache | null
}

/** System Git retains private-repo SSH agent and credential-helper support. */
export async function fetchPluginMarketplace(
  source: PluginMarketplaceRegisteredSource,
  options: FetchPluginMarketplaceOptions = {}
): Promise<PluginMarketplaceFetchResult> {
  const { url } = source.source
  const cached = options.cachedSnapshot
  if (cached?.schemaVersion === 2) {
    const remoteCommit = await resolvePluginGitRefCommit({ url, ref: source.source.ref })
    const read = catalogLoadsImagesOnDemand(url, cached.marketplaceCommit)
    if (
      remoteCommit === cached.marketplaceCommit &&
      // A blobless catalog's uncached images load when shown, so they need no new read.
      (read === true ||
        (await allSnapshotImagesCached(cached.marketplace, options.imageCache ?? null)) ||
        (read === undefined && (await pluginGitFetchesBlobsOnDemand(url))))
    ) {
      return { marketplaceCommit: cached.marketplaceCommit, marketplace: cached.marketplace }
    }
  }
  let readBlobless = false
  const { commit, value } = await readPluginGitCommit(
    {
      url,
      ref: source.source.ref,
      workingDirectory: tmpdir(),
      maxDownloadBytes: MARKETPLACE_DOWNLOAD_MAX_BYTES,
      // Why: preview assets dominate catalog repositories; only the blobs extraction reads are fetched.
      // SSH, also when an insteadOf rewrite leads there, keeps one download: each blob round opens a
      // connection, and a touch key or confirming agent prompts for every one.
      blobless: !catalogsWithoutSingleImages.has(url) && (await pluginGitFetchesBlobsOnDemand(url))
    },
    (repository, commit, blobFetcher) => {
      readBlobless = blobFetcher !== undefined
      return readMarketplaceAtCommit(
        repository,
        commit,
        source,
        blobFetcher,
        options.imageCache ?? null
      )
    }
  )
  catalogReads.set(url, { commit, blobless: readBlobless })
  return { marketplaceCommit: commit, marketplace: value.marketplace, images: value.images }
}

/** Reads only the catalog index blobs, so the rest of the repository is never written out.
 *  Prefers orca-catalog.json; repositories that only publish the frozen v1 file still load. */
async function readMarketplaceAtCommit(
  repository: string,
  commit: string,
  source: PluginMarketplaceRegisteredSource,
  blobFetcher: PluginGitObjectFetcher | undefined,
  imageCache: PluginImageCache | null
): Promise<{ marketplace: PluginMarketplace; images: Buffer[] }> {
  const catalogUrl = source.source.url
  const options = catalogGitOptions(repository)
  const indexes = await listCatalogObjects(repository, commit, CATALOG_INDEX_FILENAMES)
  const filename = indexes.get(PLUGIN_CATALOG_FILENAME)
    ? PLUGIN_CATALOG_FILENAME
    : PLUGIN_MARKETPLACE_FILENAME
  const object = indexes.get(filename)
  if (!object) {
    throw new Error(`${PLUGIN_MARKETPLACE_FILENAME} not found`)
  }
  await blobFetcher?.fetchObjects([object])
  const bytes = await gitExecFileAsyncBuffer(['cat-file', 'blob', object], {
    ...options,
    maxBuffer: MARKETPLACE_INDEX_MAX_BYTES
  }).catch((error: unknown) => {
    throw isMaxBufferOverflowError(error) ? new Error(`${filename} exceeds its size limit`) : error
  })
  const index = parsePluginMarketplaceIndex(filename, bytes.stdout)
  validateMarketplaceProvenance(source, { marketplaceCommit: commit, marketplace: index })
  const reusedImages = new Set<Buffer>()
  const loaded: CatalogLoadState = {
    files: new Map(),
    listed: new Map(),
    failed: new Set(),
    memo: createCatalogBufferMemo(),
    objects: new Map(),
    commitBlobCount: {},
    blobFetcher,
    imageCache,
    missedImageHashes: new Set(),
    reusedImages
  }
  const batched = await extractBatchedMarketplaceImages(
    index,
    repository,
    commit,
    catalogUrl,
    loaded
  )
  if (batched) {
    return {
      marketplace: batched.marketplace,
      images: batched.images.filter((image) => !reusedImages.has(image))
    }
  }
  if (blobFetcher) {
    // Why: reading the rest one at a time would fetch blob by blob; a full download reads them locally.
    throw new PluginGitFullDownloadRequired()
  }
  const { files, failed, memo } = loaded
  // Past the retained cap, read the rest one at a time, handing out each loaded file once so only what extraction keeps stays alive.
  // Failed Git reads are retried, as a fresh one-at-a-time reader would.
  const readBlob: CatalogBlobReader = async (path, maxBytes) => {
    const file = failed.has(path) ? undefined : files.get(path)
    files.delete(path)
    if (file === null || (file && file.size > maxBytes)) {
      return null
    }
    if (file?.bytes) {
      return file.bytes
    }
    const single: CatalogLoadState = { ...loaded, files: new Map(), failed: new Set() }
    await loadCatalogFiles(repository, commit, new Map([[path, maxBytes]]), single)
    return single.files.get(path)?.bytes ?? null
  }
  return extractCatalogImages(
    index,
    readBlob,
    (entry, read, remainingBudget) =>
      fillMonorepoReleaseImages(entry, catalogUrl, read, memo, remainingBudget),
    memo
  )
}

export function parsePluginMarketplaceIndex(filename: string, bytes: Buffer): PluginMarketplace {
  let raw: unknown
  try {
    raw = parseJsonWithoutByteOrderMark(bytes.toString('utf8'))
  } catch (error) {
    throw new Error(
      `invalid ${filename}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
  if (filename === PLUGIN_CATALOG_FILENAME) {
    const tooNew = pluginCatalogVersionError(raw)
    if (tooNew) {
      throw new Error(`${filename} ${tooNew}`)
    }
    const parsed = pluginCatalogSchema.safeParse(raw)
    if (!parsed.success) {
      throw new Error(`invalid ${filename}: ${formatPluginSchemaIssues(parsed.error.issues, raw)}`)
    }
    const { name, owner, plugins } = parsed.data
    return { name, owner, plugins }
  }
  const parsed = pluginMarketplaceSchema.safeParse(raw)
  if (!parsed.success) {
    throw new Error(`invalid ${filename}: ${formatPluginSchemaIssues(parsed.error.issues, raw)}`)
  }
  return parsed.data
}

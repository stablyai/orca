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
  createCatalogBufferMemo,
  extractCatalogImages,
  type CatalogBlobReader,
  type CatalogBufferMemo
} from './plugin-catalog-image-extraction'
import { fillMonorepoReleaseImages } from './plugin-catalog-monorepo-images'
import {
  CATALOG_BLOB_CACHE_MAX_BYTES,
  CATALOG_BLOB_ROUND_MAX_BYTES,
  catalogGitOptions,
  chunkByLength,
  type CatalogFetchState,
  fetchCatalogRound,
  listCatalogObjects,
  listCatalogPaths,
  LS_TREE_PATH_CHUNK_CHARS,
  pluginGitFetchesBlobsOnDemand,
  readCatalogRound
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
import type { PluginGitObjectFetcher, PluginGitTreeEntry } from '../installation/plugin-git-tree'
import type { PluginImageCache } from '../media/plugin-image-cache'
import { allSnapshotImagesCached } from './plugin-marketplace-provenance'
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
  /** Catalog images whose bytes matched their declared hash, size and format. */
  images?: Buffer[]
}

export type FetchPluginMarketplaceOptions = {
  /** Current cached snapshot; lets an unchanged remote commit skip cloning. */
  cachedSnapshot?: PluginMarketplaceCachedSnapshot | null
  /** Local verified image cache; lets refreshes reuse unchanged catalog images without fetching them. */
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
        url,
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
  catalogUrl: string,
  blobFetcher: PluginGitObjectFetcher | undefined,
  imageCache: PluginImageCache | null
): Promise<{ marketplace: PluginMarketplace; images: Buffer[] }> {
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

type CatalogLoadState = CatalogFetchState & {
  /** Paths whose Git listing or read failed; batched passes treat them as absent. */
  failed: Set<string>
  memo: CatalogBufferMemo
}

async function extractBatchedMarketplaceImages(
  index: PluginMarketplace,
  repository: string,
  commit: string,
  catalogUrl: string,
  state: CatalogLoadState
): Promise<{ marketplace: PluginMarketplace; images: Buffer[] } | null> {
  // Rerun extraction until every file it asks for is loaded, so each round's misses share a few Git calls.
  for (;;) {
    const missing = new Map<string, number>()
    const expectedHashes = new Map<string, string>()
    const requesterByHash = new Map<string, string>()
    const readBlob = async (
      path: string,
      maxBytes: number,
      expectedSha256?: string
    ): Promise<Buffer | null> => {
      const file = state.files.get(path)
      if (file === undefined || (file && !file.bytes && file.size <= maxBytes)) {
        const requester = expectedSha256 && requesterByHash.get(expectedSha256)
        // Why: paths sharing one picture wait on the first; once it verifies, extraction reuses its bytes.
        if (requester && requester !== path) {
          return null
        }
        missing.set(path, Math.max(missing.get(path) ?? 0, maxBytes))
        if (expectedSha256 && !state.missedImageHashes.has(expectedSha256)) {
          expectedHashes.set(path, expectedSha256)
          requesterByHash.set(expectedSha256, path)
        }
        return null
      }
      return file?.bytes && file.size <= maxBytes ? file.bytes : null
    }
    const extracted = await extractCatalogImages(
      index,
      readBlob,
      (entry, read, remainingBudget) =>
        fillMonorepoReleaseImages(entry, catalogUrl, read, state.memo, remainingBudget),
      state.memo,
      state.blobFetcher !== undefined
    )
    if (missing.size === 0) {
      return extracted
    }
    const ready = await fetchCatalogRound(repository, commit, missing, state, expectedHashes)
    if (!(await loadCatalogFiles(repository, commit, ready, state))) {
      return null
    }
  }
}

/** Loads files from the catalog commit, refusing to read any larger than its requested limit.
 *  Paths past the round's byte cap stay unlisted and unloaded so the next extraction pass asks again
 *  with its remaining image budget. False once retaining another file would pass the retained cap. */
async function loadCatalogFiles(
  repository: string,
  commit: string,
  requests: ReadonlyMap<string, number>,
  { files, listed, failed }: CatalogLoadState
): Promise<boolean> {
  let retainedBytes = 0
  for (const file of files.values()) {
    retainedBytes += file?.bytes?.byteLength ?? 0
  }
  const reads: Extract<PluginGitTreeEntry, { kind: 'blob' }>[] = []
  let roundBytes = 0
  // List in request order only until the round fills, so paths past it wait for a later pass.
  for (const chunk of chunkByLength([...requests.keys()], LS_TREE_PATH_CHUNK_CHARS)) {
    const unlisted = chunk.filter((path) => !listed.has(path))
    if (unlisted.length > 0) {
      await listCatalogPaths(repository, commit, unlisted, listed, failed)
    }
    for (const path of chunk) {
      const found = listed.get(path)
      if (found && found.size > requests.get(path)!) {
        files.set(path, { size: found.size, bytes: null })
        continue
      }
      if (!found) {
        files.set(path, null)
        continue
      }
      if (retainedBytes + found.size > CATALOG_BLOB_CACHE_MAX_BYTES) {
        // Sequential reads keep only what extraction holds, so a catalog this large still loads.
        return false
      }
      if (reads.length > 0 && roundBytes + found.size > CATALOG_BLOB_ROUND_MAX_BYTES) {
        return readCatalogRound(repository, reads, files, failed)
      }
      roundBytes += found.size
      retainedBytes += found.size
      reads.push({ kind: 'blob', path, object: found.object, size: found.size, executable: false })
    }
  }
  return readCatalogRound(repository, reads, files, failed)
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

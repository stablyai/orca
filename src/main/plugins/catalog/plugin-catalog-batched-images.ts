import { GitCommandTimeoutError } from '../../../shared/git/commands/git-command-timeout'
import type { PluginMarketplace } from '../../../shared/plugins/catalog/plugin-marketplace'
import type { PluginGitTreeEntry } from '../installation/plugin-git-tree'
import {
  extractCatalogImages,
  type CatalogBlobReader,
  type CatalogBufferMemo
} from './plugin-catalog-image-extraction'
import { canCacheCatalogPrefix, CatalogImagePrefix } from './plugin-catalog-image-progress'
import { fillMonorepoReleaseImages } from './plugin-catalog-monorepo-images'
import {
  CATALOG_BLOB_CACHE_MAX_BYTES,
  CATALOG_BLOB_ROUND_MAX_BYTES,
  chunkByLength,
  type CatalogFetchState,
  type CatalogFile,
  fetchCatalogRound,
  listCatalogPaths,
  LS_TREE_PATH_CHUNK_CHARS,
  readCatalogRound
} from './plugin-catalog-fetch-round'

export type CatalogLoadState = CatalogFetchState & {
  /** Paths whose Git listing or read failed; batched passes treat them as absent. */
  failed: Set<string>
  memo: CatalogBufferMemo
}

function isPendingCatalogFile(
  files: ReadonlyMap<string, CatalogFile>,
  path: string,
  maxBytes: number
): boolean {
  const file = files.get(path)
  return (
    file === undefined || (file !== null && !file.bytes && !file.released && file.size <= maxBytes)
  )
}

function loadedCatalogBytes(
  files: ReadonlyMap<string, CatalogFile>,
  path: string,
  maxBytes: number
): Buffer | null {
  const file = files.get(path)
  return file?.bytes && file.size <= maxBytes ? file.bytes : null
}

function isOverBudgetCatalogImage(
  objects: ReadonlyMap<string, string | null>,
  path: string,
  maxBytes: number,
  ruleMaxBytes: number
): boolean {
  return maxBytes < ruleMaxBytes && Boolean(objects.get(path))
}

export async function extractBatchedMarketplaceImages(
  index: PluginMarketplace,
  repository: string,
  commit: string,
  catalogUrl: string,
  state: CatalogLoadState
): Promise<{ marketplace: PluginMarketplace; images: Buffer[] } | null> {
  const prefix =
    state.blobFetcher && state.imageCache && canCacheCatalogPrefix(index, catalogUrl)
      ? new CatalogImagePrefix(state.imageCache)
      : undefined
  // Rerun extraction until every file it asks for is loaded, so each round's misses share a few Git calls.
  for (;;) {
    const missing = new Map<string, number>()
    const expectedHashes = new Map<string, string>()
    const readBlob: CatalogBlobReader = async (path, maxBytes, expectedSha256) => {
      if (isPendingCatalogFile(state.files, path, maxBytes)) {
        missing.set(path, Math.max(missing.get(path) ?? 0, maxBytes))
        if (expectedSha256 && !state.missedImageHashes.has(expectedSha256)) {
          expectedHashes.set(path, expectedSha256)
        }
        return null
      }
      return loadedCatalogBytes(state.files, path, maxBytes)
    }
    const extracted = await extractCatalogImages(
      index,
      readBlob,
      prefix
        ? undefined
        : (entry, read, remainingBudget) =>
            fillMonorepoReleaseImages(entry, catalogUrl, read, state.memo, remainingBudget),
      state.memo,
      state.blobFetcher
        ? (path, maxBytes, ruleMaxBytes) =>
            isOverBudgetCatalogImage(state.objects, path, maxBytes, ruleMaxBytes)
        : undefined,
      prefix && {
        cachedSizes: prefix.cachedSizes,
        verified: (image, bytes) => {
          // Only the prefix before the first miss has a final budget and verification order.
          if (missing.size === 0) {
            prefix.add(image, bytes)
          }
        }
      }
    )
    if (missing.size === 0) {
      return extracted
    }
    if (prefix) {
      extracted.images.length = 0
      await prefix.flush(state)
    }
    let ready: ReadonlyMap<string, number>
    try {
      ready = await fetchCatalogRound(repository, commit, missing, state, expectedHashes)
    } catch (error) {
      if (!(error instanceof GitCommandTimeoutError)) {
        throw error
      }
      return extractLoadedMarketplaceImages(index, catalogUrl, state, error, prefix)
    }
    if (!(await loadCatalogFiles(repository, commit, ready, state))) {
      return null
    }
  }
}

/** After a blob-fetch timeout, keeps verified images, drops rejected ones and leaves unread declared
 *  ones listed to load when shown. Rethrows the timeout when an unread monorepo manifest or its images
 *  would decide what a release lists, so the previous snapshot stays. */
async function extractLoadedMarketplaceImages(
  index: PluginMarketplace,
  catalogUrl: string,
  state: CatalogLoadState,
  timeout: GitCommandTimeoutError,
  prefix: CatalogImagePrefix | undefined
): Promise<{ marketplace: PluginMarketplace; images: Buffer[] }> {
  const readLoaded: CatalogBlobReader = async (path, maxBytes) =>
    loadedCatalogBytes(state.files, path, maxBytes)
  return extractCatalogImages(
    index,
    readLoaded,
    async (entry, read, remainingBudget) => {
      let pending = false
      const filled = await fillMonorepoReleaseImages(
        entry,
        catalogUrl,
        async (path, maxBytes, expectedSha256) => {
          pending ||= isPendingCatalogFile(state.files, path, maxBytes)
          return read(path, maxBytes, expectedSha256)
        },
        state.memo,
        remainingBudget
      )
      if (pending) {
        throw timeout
      }
      return filled
    },
    state.memo,
    (path, maxBytes, ruleMaxBytes) =>
      isOverBudgetCatalogImage(state.objects, path, maxBytes, ruleMaxBytes) ||
      isPendingCatalogFile(state.files, path, maxBytes),
    prefix
  )
}

/** Loads files from the catalog commit, refusing to read any larger than its requested limit.
 *  Paths past the round's byte cap stay unlisted and unloaded so the next extraction pass asks again
 *  with its remaining image budget. False once retaining another file would pass the retained cap. */
export async function loadCatalogFiles(
  repository: string,
  commit: string,
  requests: ReadonlyMap<string, number>,
  { files, listed, failed }: CatalogLoadState
): Promise<boolean> {
  let retainedBytes = 0
  for (const file of files.values()) {
    retainedBytes += file?.released ? file.size : (file?.bytes?.byteLength ?? 0)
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

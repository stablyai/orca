import { GitCommandTimeoutError } from '../../../shared/git/commands/git-command-timeout'
import type { PluginMarketplace } from '../../../shared/plugins/catalog/plugin-marketplace'
import type { PluginGitTreeEntry } from '../installation/plugin-git-tree'
import {
  extractCatalogImages,
  type CatalogBlobReader,
  type CatalogBufferMemo
} from './plugin-catalog-image-extraction'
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
  return file === undefined || (file !== null && !file.bytes && file.size <= maxBytes)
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
  // Rerun extraction until every file it asks for is loaded, so each round's misses share a few Git calls.
  for (;;) {
    const missing = new Map<string, number>()
    const expectedHashes = new Map<string, string>()
    const requesterByHash = new Map<string, string>()
    const failedHashes = new Set<string>()
    const readBlob: CatalogBlobReader = async (path, maxBytes, expectedSha256) => {
      if (isPendingCatalogFile(state.files, path, maxBytes)) {
        if (expectedSha256 && !failedHashes.has(expectedSha256)) {
          const requester = requesterByHash.get(expectedSha256) ?? path
          // Paths sharing one picture wait on the first; extraction reuses its bytes once they verify.
          if (requester !== path) {
            return null
          }
          requesterByHash.set(expectedSha256, path)
          if (!state.missedImageHashes.has(expectedSha256)) {
            expectedHashes.set(path, expectedSha256)
          }
        }
        missing.set(path, Math.max(missing.get(path) ?? 0, maxBytes))
        return null
      }
      if (expectedSha256) {
        // Extraction asks for a hash again only if this read fails it; the other paths then load together.
        failedHashes.add(expectedSha256)
      }
      return loadedCatalogBytes(state.files, path, maxBytes)
    }
    const extracted = await extractCatalogImages(
      index,
      readBlob,
      (entry, read, remainingBudget) =>
        fillMonorepoReleaseImages(entry, catalogUrl, read, state.memo, remainingBudget),
      state.memo,
      state.blobFetcher
        ? (path, maxBytes, ruleMaxBytes) =>
            isOverBudgetCatalogImage(state.objects, path, maxBytes, ruleMaxBytes)
        : undefined
    )
    if (missing.size === 0) {
      return extracted
    }
    let ready: ReadonlyMap<string, number>
    try {
      ready = await fetchCatalogRound(repository, commit, missing, state, expectedHashes)
    } catch (error) {
      if (!(error instanceof GitCommandTimeoutError)) {
        throw error
      }
      return extractLoadedMarketplaceImages(index, catalogUrl, state, error)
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
  timeout: GitCommandTimeoutError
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
      isPendingCatalogFile(state.files, path, maxBytes)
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
  const heldByObject = new Map<string, Buffer>()
  for (const [path, blob] of listed) {
    const bytes = files.get(path)?.bytes
    if (blob && bytes) {
      heldByObject.set(blob.object, bytes)
    }
  }
  let retainedBytes = 0
  for (const bytes of heldByObject.values()) {
    retainedBytes += bytes.byteLength
  }
  const roundObjects = new Set<string>()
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
      // Paths of one Git object share its bytes, so only the first of them is read and counted.
      const held = heldByObject.get(found.object)
      if (held) {
        files.set(path, { size: found.size, bytes: held })
        continue
      }
      if (!roundObjects.has(found.object)) {
        if (retainedBytes + found.size > CATALOG_BLOB_CACHE_MAX_BYTES) {
          // Sequential reads keep only what extraction holds, so a catalog this large still loads.
          return false
        }
        if (reads.length > 0 && roundBytes + found.size > CATALOG_BLOB_ROUND_MAX_BYTES) {
          return readCatalogRound(repository, reads, files, failed)
        }
        roundObjects.add(found.object)
        roundBytes += found.size
        retainedBytes += found.size
      }
      reads.push({ kind: 'blob', path, object: found.object, size: found.size, executable: false })
    }
  }
  return readCatalogRound(repository, reads, files, failed)
}

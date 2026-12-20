import { isCatalogWslUnavailable } from '../../../shared/plugins/catalog/plugin-catalog-git-error'
import { withPluginGitRuntime } from '../installation/plugin-git-runtime'
import { PLUGIN_IMAGE_RULES } from '../../../shared/plugins/images/plugin-image-fields'
import { pluginGitBuffer } from '../installation/plugin-git-exec'
import {
  gitSupportsBlobFetch,
  pluginGitUrlResolvesToHttps
} from '../installation/plugin-git-repository'
import {
  readPluginGitBatchBlobs,
  type PluginGitObjectFetcher,
  type PluginGitTreeEntry
} from '../installation/plugin-git-tree'
import type { PluginImageCache } from '../media/plugin-image-cache'
import { reuseCachedCatalogBlobs } from './plugin-catalog-cached-blobs'

const CATALOG_GIT_TIMEOUT_MS = 120_000

/** Why offline: a read of a blob the clone lacks must fail, not lazily fetch past the download cap. */
export function catalogGitOptions(repository: string): {
  cwd: string
  timeout: number
} {
  return { cwd: repository, timeout: CATALOG_GIT_TIMEOUT_MS }
}
// Keep each ls-tree argv well under the Windows command-line limit.
export const LS_TREE_PATH_CHUNK_CHARS = 16 * 1024
// Blobs fetched per request into the blobless clone.
export const CATALOG_FETCH_ROUND_MAX_OBJECTS = 64
// Extraction's 64 MiB image budget plus one round of reads that budget later refuses; past it, read sequentially.
export const CATALOG_BLOB_CACHE_MAX_BYTES = 96 * 1024 * 1024
// One cat-file or image-cache batch per round; extraction spends its budget between rounds.
export const CATALOG_BLOB_ROUND_MAX_BYTES = 32 * 1024 * 1024
// A size-limited fetch resends every blob of the commit up to its limit, including ones already local.
const CATALOG_TAIL_FETCH_MAX_BYTES = 32 * 1024 * 1024

/** Whether a catalog read of `url` can stay blobless and fetch single blobs later: HTTPS and Git 2.29+. */
export async function pluginGitFetchesBlobsOnDemand(url: string): Promise<boolean> {
  return withPluginGitRuntime(async () => {
    return (await gitSupportsBlobFetch()) && (await pluginGitUrlResolvesToHttps(url))
  })
}

/** A regular file's size and, when it fit the largest requested limit, its bytes; null when absent. */
export type CatalogFile = { size: number; bytes: Buffer | null } | null
export type ListedBlob = { object: string; size: number } | null

export type CatalogFetchState = {
  files: Map<string, CatalogFile>
  listed: Map<string, ListedBlob>
  /** Object id per requested path, null when the path is not a regular file; listed once per path. */
  objects: Map<string, string | null>
  /** Blob count of the commit, counted when a size-limited fetch is first considered. */
  commitBlobCount: { pending?: Promise<number> }
  blobFetcher: PluginGitObjectFetcher | undefined
  imageCache?: PluginImageCache | null
  /** A cold cache misses the same images on every 64-object round. Forget misses after this fetch. */
  missedImageHashes: Set<string>
  /** Buffers satisfied from imageCache, so provenance does not rewrite them back to disk. */
  reusedImages?: Set<Buffer>
}

/** Fetches the next round of requested blobs; returns the requests now readable without a lazy fetch.
 *  Paths past the round stay unrequested, so the next extraction pass asks again with its remaining budget. */
export async function fetchCatalogRound(
  repository: string,
  commit: string,
  requests: ReadonlyMap<string, number>,
  {
    files,
    listed,
    objects,
    commitBlobCount,
    blobFetcher,
    imageCache,
    missedImageHashes,
    reusedImages
  }: CatalogFetchState,
  expectedHashes?: ReadonlyMap<string, string>
): Promise<ReadonlyMap<string, number>> {
  if (!blobFetcher) {
    return requests
  }
  const unlisted = [...requests.keys()].filter((path) => !objects.has(path))
  try {
    await listCatalogObjects(repository, commit, unlisted, objects)
  } catch (error) {
    if (isCatalogWslUnavailable(error)) {
      throw error
    }
    // Batched passes treat these as absent. Why not read them anyway: a sized listing records a blob the clone lacks as absent.
    for (const path of unlisted.filter((path) => !objects.has(path))) {
      files.set(path, null)
    }
  }
  let pending = new Map([...requests].filter(([path]) => objects.has(path)))
  const local = new Set<string>()
  let fetchedBytes = 0
  for (const [path, blob] of listed) {
    if (blob) {
      local.add(path)
      fetchedBytes += blob.size
    }
  }
  if (imageCache && expectedHashes && expectedHashes.size > 0) {
    const reused = await reuseCachedCatalogBlobs({
      pending,
      objects,
      local,
      files,
      listed,
      expectedHashes,
      imageCache,
      missedImageHashes,
      ...(reusedImages ? { reusedImages } : {}),
      maxRetainedBytes: CATALOG_BLOB_CACHE_MAX_BYTES,
      maxRoundBytes: CATALOG_BLOB_ROUND_MAX_BYTES
    })
    fetchedBytes += reused.reusedBytes
    pending = reused.remaining
    if (pending.size === 0) {
      return pending
    }
  }
  // Why: a blobless clone has no sizes, so a nearly spent budget would fetch every image to refuse it.
  // Once past the retained cap or once the remaining budget shrinks below the smallest image limit,
  // one size-limited fetch brings the rest that could still fit; any still missing are larger.
  // It also resends local blobs, so it runs only while every blob of the commit at its limit fits its cap.
  const maxRequested = Math.max(0, ...pending.values())
  const budgetNearlySpent = fetchedBytes > 0 && maxRequested < PLUGIN_IMAGE_RULES.icon.maxBytes
  const waiting =
    fetchedBytes >= CATALOG_BLOB_CACHE_MAX_BYTES || budgetNearlySpent
      ? selectCatalogFetchRound(pending, objects, local, 0).waiting
      : []
  const limit = Math.max(0, ...waiting.map((blob) => blob.maxBytes))
  const tailFetchFitsCap =
    waiting.length > 0 &&
    limit * (await (commitBlobCount.pending ??= countCommitBlobs(repository, commit))) <=
      CATALOG_TAIL_FETCH_MAX_BYTES
  if (tailFetchFitsCap) {
    const present = await blobFetcher.fetchBlobsUpTo(
      waiting.map((blob) => blob.object),
      limit
    )
    for (const blob of waiting) {
      if (!present.has(blob.object)) {
        files.set(blob.path, null)
      }
    }
    return new Map([...pending].filter(([path]) => files.get(path) !== null))
  }
  const round = selectCatalogFetchRound(pending, objects, local, CATALOG_FETCH_ROUND_MAX_OBJECTS)
  await blobFetcher.fetchObjects(round.objects)
  return round.ready
}

/** Every blob path of the commit, counted from local trees; infinite when it cannot be listed. */
async function countCommitBlobs(repository: string, commit: string): Promise<number> {
  try {
    const listing = await pluginGitBuffer(['ls-tree', '-r', '-z', '--name-only', commit], {
      ...catalogGitOptions(repository),
      maxBuffer: 16 * 1024 * 1024
    })
    return listing.stdout.toString('utf8').split('\0').length - 1
  } catch (error) {
    if (isCatalogWslUnavailable(error)) {
      throw error
    }
    return Infinity
  }
}

/** Picks, in request order, the paths one blob fetch makes readable: paths absent from the tree,
 *  already local, or sharing a picked blob, plus new blobs up to `maxObjects`. The rest wait. */
export function selectCatalogFetchRound(
  requests: ReadonlyMap<string, number>,
  objects: ReadonlyMap<string, string | null>,
  local: ReadonlySet<string>,
  maxObjects: number
): {
  ready: Map<string, number>
  objects: string[]
  waiting: { path: string; object: string; maxBytes: number }[]
} {
  const ready = new Map<string, number>()
  const picked = new Set<string>()
  const waiting: { path: string; object: string; maxBytes: number }[] = []
  for (const [path, maxBytes] of requests) {
    const object = objects.get(path)
    if (object && !local.has(path) && !picked.has(object)) {
      if (picked.size >= maxObjects) {
        waiting.push({ path, object, maxBytes })
        continue
      }
      picked.add(object)
    }
    ready.set(path, maxBytes)
  }
  return { ready, objects: [...picked], waiting }
}

/** Object ids of regular files (null otherwise), listed without sizes so a blobless clone fetches nothing. */
export async function listCatalogObjects(
  repository: string,
  commit: string,
  paths: string[],
  objects = new Map<string, string | null>()
): Promise<Map<string, string | null>> {
  for (const chunk of chunkByLength(paths, LS_TREE_PATH_CHUNK_CHARS)) {
    for (const [path, blob] of await listTreeBlobs(repository, commit, chunk, false)) {
      objects.set(path, blob?.object ?? null)
    }
  }
  return objects
}

/** Regular files among `paths` with their sizes (null otherwise), keyed by requested path.
 *  A blobless clone must fetch each blob to report its size. */
export async function listCatalogBlobs(
  repository: string,
  commit: string,
  paths: string[]
): Promise<Map<string, ListedBlob>> {
  const blobs = new Map<string, ListedBlob>()
  for (const [path, blob] of await listTreeBlobs(repository, commit, paths, true)) {
    blobs.set(path, blob?.size === undefined ? null : { object: blob.object, size: blob.size })
  }
  return blobs
}

async function listTreeBlobs(
  repository: string,
  commit: string,
  paths: string[],
  sized: boolean
): Promise<Map<string, { object: string; size?: number } | null>> {
  const listing = await pluginGitBuffer(
    ['ls-tree', ...(sized ? ['-l'] : []), '-z', commit, '--', ...paths],
    { ...catalogGitOptions(repository), maxBuffer: paths.length * 4 * 1024 }
  )
  const entries = new Map<string, { object: string; size?: number }>()
  for (const record of listing.stdout.toString('utf8').split('\0')) {
    const match = /^100(?:644|755) blob ([0-9a-f]{40})(?: +([0-9]+))?\t(.+)$/s.exec(record)
    if (match) {
      const [, object, size, path] = match
      entries.set(
        path!,
        size === undefined ? { object: object! } : { object: object!, size: Number(size) }
      )
    }
  }
  return new Map(paths.map((path) => [path, entries.get(gitTreePath(path)) ?? null]))
}

export function chunkByLength(paths: string[], maxChars: number): string[][] {
  const chunks: string[][] = []
  let chars = maxChars
  for (const path of paths) {
    if (chars + path.length > maxChars) {
      chunks.push([])
      chars = 0
    }
    chunks.at(-1)!.push(path)
    chars += path.length + 1
  }
  return chunks
}

/** Git for Windows accepts either separator in a pathspec but always lists `/`. */
function gitTreePath(path: string): string {
  return process.platform === 'win32' ? path.replaceAll('\\', '/') : path
}

export async function listCatalogPaths(
  repository: string,
  commit: string,
  paths: string[],
  listed: Map<string, ListedBlob>,
  failed: Set<string>
): Promise<void> {
  try {
    for (const [path, blob] of await listCatalogBlobs(repository, commit, paths)) {
      listed.set(path, blob)
    }
  } catch (error) {
    if (isCatalogWslUnavailable(error)) {
      throw error
    }
    for (const path of paths) {
      failed.add(path)
    }
  }
}

export async function readCatalogRound(
  repository: string,
  reads: Extract<PluginGitTreeEntry, { kind: 'blob' }>[],
  files: Map<string, CatalogFile>,
  failed: Set<string>
): Promise<true> {
  const options = catalogGitOptions(repository)
  if (reads.length === 0) {
    return true
  }
  try {
    const objects = [...new Map(reads.map((read) => [read.object, read])).values()]
    const batch = await pluginGitBuffer(['cat-file', '--batch'], {
      ...options,
      stdin: objects.map((read) => `${read.object}\n`).join(''),
      maxBuffer: objects.reduce((total, read) => total + read.size + 128, 0)
    })
    const contents = readPluginGitBatchBlobs(batch.stdout, objects)
    for (const read of reads) {
      files.set(read.path, { size: read.size, bytes: contents.get(read.object) ?? null })
    }
  } catch (error) {
    if (isCatalogWslUnavailable(error)) {
      throw error
    }
    for (const read of reads) {
      files.set(read.path, null)
      failed.add(read.path)
    }
  }
  return true
}

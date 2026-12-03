import { gitExecFileAsyncBuffer } from '../../git/command-runner/git-exec-file'
import { offlineGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import type { PluginGitObjectFetcher } from '../installation/plugin-git-repository'

const CATALOG_GIT_TIMEOUT_MS = 120_000

/** Why offline: a read of a blob the clone lacks must fail, not lazily fetch past the download cap. */
export function catalogGitOptions(repository: string): {
  cwd: string
  timeout: number
  env: NodeJS.ProcessEnv
} {
  return { cwd: repository, timeout: CATALOG_GIT_TIMEOUT_MS, env: offlineGitEnv() }
}
// Keep each ls-tree argv well under the Windows command-line limit.
export const LS_TREE_PATH_CHUNK_CHARS = 16 * 1024
// Blobs fetched per request into the blobless clone; object ids ride on the command line.
const CATALOG_FETCH_ROUND_MAX_OBJECTS = 64
// Extraction's 64 MiB image budget plus one round of reads that budget later refuses; past it, read sequentially.
export const CATALOG_BLOB_CACHE_MAX_BYTES = 96 * 1024 * 1024
// A size-limited fetch resends every blob of the commit up to its limit, including ones already local.
const CATALOG_TAIL_FETCH_MAX_BYTES = 32 * 1024 * 1024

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
}

/** Fetches the next round of requested blobs; returns the requests now readable without a lazy fetch.
 *  Paths past the round stay unrequested, so the next extraction pass asks again with its remaining budget. */
export async function fetchCatalogRound(
  repository: string,
  commit: string,
  requests: ReadonlyMap<string, number>,
  { files, listed, objects, commitBlobCount, blobFetcher }: CatalogFetchState
): Promise<ReadonlyMap<string, number>> {
  if (!blobFetcher) {
    return requests
  }
  const unlisted = [...requests.keys()].filter((path) => !objects.has(path))
  try {
    await listCatalogObjects(repository, commit, unlisted, objects)
  } catch {
    // Batched passes treat these as absent. Why not read them anyway: a sized listing records a blob the clone lacks as absent.
    for (const path of unlisted.filter((path) => !objects.has(path))) {
      files.set(path, null)
    }
  }
  const pending = new Map([...requests].filter(([path]) => objects.has(path)))
  const local = new Set<string>()
  let fetchedBytes = 0
  for (const [path, blob] of listed) {
    if (blob) {
      local.add(path)
      fetchedBytes += blob.size
    }
  }
  // Why: a blobless clone has no sizes, so a nearly spent budget would fetch every image to refuse it.
  // Past the cap, one size-limited fetch brings the rest that could still fit; any still missing are larger.
  // It also resends local blobs, so it runs only while every blob of the commit at its limit fits its cap.
  const waiting =
    fetchedBytes >= CATALOG_BLOB_CACHE_MAX_BYTES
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
    const listing = await gitExecFileAsyncBuffer(['ls-tree', '-r', '-z', '--name-only', commit], {
      ...catalogGitOptions(repository),
      maxBuffer: 16 * 1024 * 1024
    })
    return listing.stdout.toString('utf8').split('\0').length - 1
  } catch {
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
  const listing = await gitExecFileAsyncBuffer(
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

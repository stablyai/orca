import { tmpdir } from 'node:os'
import {
  PLUGIN_GIT_DOWNLOAD_TOO_LARGE,
  PluginGitFullDownloadRequired,
  readPluginGitCommit
} from '../installation/plugin-git-repository'
import type { PluginGitTreeEntry } from '../installation/plugin-git-tree'
import {
  listCatalogBlobs,
  listCatalogObjects,
  readCatalogRound,
  resolveCatalogBloblessFetch,
  type CatalogFile
} from './plugin-catalog-fetch-round'

// Room for the commit and its trees, which every read downloads before its blobs.
const CATALOG_TREES_MAX_BYTES = 16 * 1024 * 1024
export const CATALOG_COPY_IMAGES_MAX_BYTES = 64 * 1024 * 1024

/** `files` has each of `limits`' paths, null when absent or over its byte limit; `blobBytes` counts
 *  the oversized ones too. Null when the host refuses. */
export type CatalogBlobsReader = (
  limits: ReadonlyMap<string, number>
) => Promise<{ files: ReadonlyMap<string, Buffer | null>; blobBytes: number } | null>

/** Opens one catalog commit for as long as `use` reads from it; false when the catalog cannot serve
 *  single images (unsupported transport, old Git, or a host refusing blob fetches). */
export type CatalogCommitOpener = (
  url: string,
  commit: string,
  use: (read: CatalogBlobsReader) => Promise<boolean>
) => Promise<boolean>

/** One blobless copy of `commit`: its trees, then only the blobs `use` asks for. */
export async function openCatalogCommit(
  url: string,
  commit: string,
  use: (read: CatalogBlobsReader) => Promise<boolean>
): Promise<boolean> {
  const decision = await resolveCatalogBloblessFetch(url)
  if (!decision.allowed) {
    console.warn(`[plugins] skipping on-demand catalog image fetch for ${url}: ${decision.reason}`)
    return false
  }
  let treesFetched = false
  let fetched = false
  const opened = readPluginGitCommit(
    {
      url,
      ref: commit,
      workingDirectory: tmpdir(),
      maxDownloadBytes: CATALOG_TREES_MAX_BYTES + CATALOG_COPY_IMAGES_MAX_BYTES,
      blobless: true
    },
    async (repository, resolved, blobFetcher) => {
      // Why none, not a fallback: a host refusing the filter or blob fetches, or ignoring the filter,
      // keeps doing so, and one image never justifies downloading the whole catalog, again after each eviction.
      if (!blobFetcher) {
        return false
      }
      treesFetched = true
      return use(async (limits) => {
        const objects = await listCatalogObjects(repository, resolved, [...limits.keys()])
        const wanted = [...objects.values()].filter((object) => object !== null)
        const local = await blobFetcher.fetchObjects(wanted).catch((error: unknown) => {
          if (error instanceof PluginGitFullDownloadRequired) {
            return null
          }
          throw error
        })
        // Why: blobs here before any fetch mean the host ignored the filter and sent the whole catalog.
        if (local === null || (!fetched && local > 0)) {
          return null
        }
        fetched ||= wanted.length > 0
        return readCatalogBlobs(repository, resolved, limits)
      })
    }
  )
  // Why false: trees alone past the cap never shrink, so every retry would overrun it.
  return opened.then(
    ({ value }) => value,
    (error: unknown) => {
      if (
        !treesFetched &&
        error instanceof Error &&
        error.message === PLUGIN_GIT_DOWNLOAD_TOO_LARGE
      ) {
        return false
      }
      throw error
    }
  )
}

async function readCatalogBlobs(
  repository: string,
  commit: string,
  limits: ReadonlyMap<string, number>
): Promise<{ files: Map<string, Buffer | null>; blobBytes: number }> {
  const paths = [...limits.keys()]
  const reads: Extract<PluginGitTreeEntry, { kind: 'blob' }>[] = []
  let blobBytes = 0
  for (const [path, blob] of await listCatalogBlobs(repository, commit, paths)) {
    blobBytes += blob?.size ?? 0
    if (blob && blob.size <= limits.get(path)!) {
      reads.push({ kind: 'blob', path, ...blob, executable: false })
    }
  }
  const files = new Map<string, CatalogFile>()
  const failed = new Set<string>()
  await readCatalogRound(repository, reads, files, failed)
  if (failed.size > 0) {
    throw new Error('could not read catalog images from Git')
  }
  return {
    files: new Map(paths.map((path) => [path, files.get(path)?.bytes ?? null])),
    blobBytes
  }
}

import type { PluginGitTreeEntry } from '../installation/plugin-git-tree'
import {
  CATALOG_BLOB_CACHE_MAX_BYTES,
  CATALOG_BLOB_ROUND_MAX_BYTES,
  type CatalogFetchState,
  chunkByLength,
  listCatalogPaths,
  LS_TREE_PATH_CHUNK_CHARS,
  readCatalogRound
} from './plugin-catalog-fetch-round'

/** Loads files from the catalog commit, refusing to read any larger than its requested limit.
 *  Paths past the round's byte cap stay unlisted and unloaded so the next extraction pass asks again
 *  with its remaining image budget. False once retaining another file would pass the retained cap. */
export async function loadCatalogFiles(
  repository: string,
  commit: string,
  requests: ReadonlyMap<string, number>,
  { files, listed, failed }: Pick<CatalogFetchState, 'files' | 'listed'> & { failed: Set<string> }
): Promise<boolean> {
  // Why by object: paths with the same bytes share one blob and one buffer, so they count once.
  const loadedObjects = new Map<string, Buffer>()
  let retainedBytes = 0
  for (const [path, file] of files) {
    const object = listed.get(path)?.object
    if (file?.bytes && !(object && loadedObjects.has(object))) {
      retainedBytes += file.bytes.byteLength
      if (object) {
        loadedObjects.set(object, file.bytes)
      }
    }
  }
  const queuedObjects = new Set<string>()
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
      const loadedBytes = loadedObjects.get(found.object)
      if (loadedBytes) {
        files.set(path, { size: found.size, bytes: loadedBytes })
        continue
      }
      // Why only a new object: cat-file reads a repeated object once into one shared buffer.
      if (!queuedObjects.has(found.object)) {
        if (retainedBytes + found.size > CATALOG_BLOB_CACHE_MAX_BYTES) {
          // Sequential reads keep only what extraction holds, so a catalog this large still loads.
          return false
        }
        if (reads.length > 0 && roundBytes + found.size > CATALOG_BLOB_ROUND_MAX_BYTES) {
          return readCatalogRound(repository, reads, files, failed)
        }
        roundBytes += found.size
        retainedBytes += found.size
        queuedObjects.add(found.object)
      }
      reads.push({ kind: 'blob', path, object: found.object, size: found.size, executable: false })
    }
  }
  return readCatalogRound(repository, reads, files, failed)
}

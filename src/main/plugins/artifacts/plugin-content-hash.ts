import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { pluginInstallFiles } from '#shared/plugins/installation/plugin-install-files'
import {
  PLUGIN_MANIFEST_FILENAME,
  type PluginManifest
} from '#shared/plugins/manifest/plugin-manifest'
import { pluginPathSegmentError } from '../../../shared/plugins/installation/plugin-path-safety'
import { errorMessage } from '../../../shared/errors/error-message'
import { isNestedWorktree } from './plugin-nested-worktree'

// Immutable installs use sorted path/content hashes and reject symlinks to stay self-contained.

export const MAX_PLUGIN_FILES = 2_000
export const MAX_PLUGIN_TOTAL_BYTES = 50 * 1024 * 1024

type PluginFile = { path: string; size: number }

// Why dev only: an author's folder holds generated types, Git data and installed packages, at any
// depth (a nested build/node_modules too); installed trees keep hashing everything but the root
// .git, so nothing they run escapes the content hash.
export const DEV_FOLDER_SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([
  '.git',
  '.orca',
  'node_modules'
])

export type PluginTreeHashResult =
  | { ok: true; hash: string; fileCount: number; totalBytes: number }
  | { ok: false; error: string }

async function collectFiles(
  root: string,
  dir: string,
  files: PluginFile[],
  counters: { entries: number; bytes: number },
  dev: { manifestPaths: ReadonlySet<string> } | null
): Promise<string | null> {
  const entries = await readdir(dir, { withFileTypes: true })
  // localeCompare varies by locale/ICU; content identities must match across hosts.
  entries.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0))
  for (const entry of entries) {
    if (
      (dir === root && entry.name === '.git') ||
      (dev && DEV_FOLDER_SKIPPED_DIRECTORIES.has(entry.name))
    ) {
      continue
    }
    const full = join(dir, entry.name)
    if (dev && entry.isDirectory() && (await isNestedWorktree({ root, dir: full, ...dev }))) {
      continue
    }
    const segmentError = pluginPathSegmentError(entry.name)
    if (segmentError) {
      return `unsafe plugin path segment "${entry.name}": ${segmentError}`
    }
    const stat = await lstat(full)
    counters.entries += 1
    if (counters.entries > MAX_PLUGIN_FILES) {
      return `plugin exceeds the ${MAX_PLUGIN_FILES}-entry limit`
    }
    if (stat.isSymbolicLink()) {
      return `symlink not allowed in plugin content: ${relative(root, full)}`
    }
    if (stat.isDirectory()) {
      const error = await collectFiles(root, full, files, counters, dev)
      if (error) {
        return error
      }
    } else if (stat.isFile()) {
      counters.bytes += stat.size
      if (counters.bytes > MAX_PLUGIN_TOTAL_BYTES) {
        return `plugin exceeds the ${MAX_PLUGIN_TOTAL_BYTES}-byte limit`
      }
      files.push({ path: full, size: stat.size })
    } else {
      return `unsupported plugin entry type: ${relative(root, full)}`
    }
  }
  return null
}

async function hashFileBounded(
  hash: ReturnType<typeof createHash>,
  file: PluginFile,
  fileHash: ReturnType<typeof createHash> | null
): Promise<number> {
  let bytesRead = 0
  for await (const chunk of createReadStream(file.path)) {
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    bytesRead += bytes.byteLength
    if (bytesRead > file.size || bytesRead > MAX_PLUGIN_TOTAL_BYTES) {
      throw new Error(`plugin file changed while hashing: ${file.path}`)
    }
    hash.update(bytes)
    fileHash?.update(bytes)
  }
  if (bytesRead !== file.size) {
    throw new Error(`plugin file changed while hashing: ${file.path}`)
  }
  return bytesRead
}

/** `fileDigests` (optional) receives each file's own sha256, keyed by its `/`-separated path, from
 *  the same read that hashes the tree, so a later serve can prove it sends exactly those bytes.
 *  `only` (optional) hashes just the files whose lowercased `/`-separated path it holds; the whole
 *  tree is still walked, so its limits and symlink rule apply as before.
 *  `manifestPaths` (with `devFolder`) keeps a nested worktree that holds a file the manifest names. */
export async function hashPluginTree(
  root: string,
  options: {
    fileDigests?: Map<string, string>
    /** Limit individual digests without excluding files from the tree hash. */
    digestFilter?: (path: string) => boolean
    devFolder?: boolean
    manifestPaths?: ReadonlySet<string>
    only?: ReadonlySet<string>
    /** Install selection on case-sensitive, slash-separated source paths. */
    include?: (path: string) => boolean
  } = {}
): Promise<PluginTreeHashResult> {
  const files: PluginFile[] = []
  try {
    const counters = { entries: 0, bytes: 0 }
    const dev = options.devFolder
      ? { manifestPaths: options.manifestPaths ?? new Set<string>() }
      : null
    const error = await collectFiles(root, root, files, counters, dev)
    if (error) {
      return { ok: false, error }
    }
    const hash = createHash('sha256')
    // Length framing prevents delimiter-containing paths/bytes from sharing a hash preimage.
    hash.update('orca-plugin-tree-v1\0')
    let totalBytes = 0
    let fileCount = 0
    for (const file of files) {
      const fromRoot = relative(root, file.path)
      // Match the copy filter. A literal backslash on POSIX is part of a filename.
      if (options.include && !options.include(fromRoot.split(sep).join('/'))) {
        continue
      }
      // Keep existing tree identities, including the original cross-platform path framing.
      const rel = fromRoot.replaceAll('\\', '/')
      // Why lowercased: macOS and Windows open `Orca-Plugin.json` for `orca-plugin.json`.
      if (options.only && !options.only.has(rel.toLowerCase())) {
        continue
      }
      totalBytes += file.size
      fileCount += 1
      if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
        return { ok: false, error: `plugin exceeds the ${MAX_PLUGIN_TOTAL_BYTES}-byte limit` }
      }
      hashLength(hash, Buffer.byteLength(rel, 'utf8'))
      hash.update(rel, 'utf8')
      hashLength(hash, file.size)
      const fileHash =
        options.fileDigests && (!options.digestFilter || options.digestFilter(rel))
          ? createHash('sha256')
          : null
      await hashFileBounded(hash, file, fileHash)
      if (fileHash) {
        options.fileDigests?.set(rel, fileHash.digest('hex'))
      }
    }
    // Hex (not base64) because the hash becomes a directory name.
    return {
      ok: true,
      hash: hash.digest('hex'),
      fileCount,
      totalBytes
    }
  } catch (error) {
    return { ok: false, error: errorMessage(error) }
  }
}

/** The file selection must come from the same manifest bytes included in the source hash. */
export async function hashPluginSourceTree(
  root: string,
  manifest: PluginManifest,
  manifestBytes: Uint8Array
): Promise<PluginTreeHashResult> {
  const fileDigests = new Map<string, string>()
  const result = await hashPluginTree(root, {
    fileDigests,
    digestFilter: (path) => path.toLowerCase() === PLUGIN_MANIFEST_FILENAME,
    include: pluginInstallFiles(manifest)?.includes
  })
  if (!result.ok) {
    return result
  }
  const digest =
    fileDigests.get(PLUGIN_MANIFEST_FILENAME) ??
    [...fileDigests].find(([path]) => path.toLowerCase() === PLUGIN_MANIFEST_FILENAME)?.[1]
  return digest === createHash('sha256').update(manifestBytes).digest('hex')
    ? result
    : { ok: false, error: 'plugin manifest changed during inspection; try again' }
}

function hashLength(hash: ReturnType<typeof createHash>, length: number): void {
  const framedLength = Buffer.allocUnsafe(8)
  framedLength.writeBigUInt64BE(BigInt(length))
  hash.update(framedLength)
}

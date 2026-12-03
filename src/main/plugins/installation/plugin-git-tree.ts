import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { offlineGitEnv } from '../../git/command-runner/git-environment/git-process-env'
import {
  pluginGitTreeArgs,
  pluginGitUnsizedTreeArgs
} from '../../../shared/plugins/installation/plugin-git-arguments'
import {
  isPluginRepositoryPath,
  pluginRelativePathError
} from '../../../shared/plugins/installation/plugin-path-safety'
import { MAX_PLUGIN_FILES, MAX_PLUGIN_TOTAL_BYTES } from '../artifacts/plugin-content-hash'

const MAX_PATH_BYTES = 1024
const MAX_PATH_DEPTH = 64
const TREE_METADATA_MAX_BYTES = MAX_PLUGIN_FILES * (MAX_PATH_BYTES + 128)
const PLUGIN_GIT_TREE_TIMEOUT_MS = 120_000

/** Runs one read-only Git command in `cwd` and resolves its stdout bytes; rejects on failure. */
export type PluginGitBytesRunner = (
  args: string[],
  options: {
    cwd: string
    timeoutMs: number
    maxBytes: number
    stdin?: string
    /** Overrides the environment, so a read can be kept off the network. */
    env?: NodeJS.ProcessEnv
  }
) => Promise<Buffer>

/** Fetches the objects a blobless read needs from its remote. */
export type PluginGitObjectFetcher = {
  fetchObjects: (objects: readonly string[]) => Promise<void>
  /** Fetches every blob of the commit up to `maxBytes` and returns which of `objects` are now present;
   *  one still missing is known to be larger. */
  fetchBlobsUpTo: (objects: readonly string[], maxBytes: number) => Promise<ReadonlySet<string>>
}

export type PluginGitTreeEntry =
  | { kind: 'tree'; path: string }
  | { kind: 'blob'; path: string; object: string; size: number; executable: boolean }

/** A tree entry whose blob has no size yet, as a blobless clone reports it. */
export type PluginGitUnsizedTreeEntry =
  | { kind: 'tree'; path: string }
  | { kind: 'blob'; path: string; object: string; executable: boolean }

// Why: case-insensitive and NFC-normalizing filesystems (macOS, Windows) merge these; the
// upper-then-lower round trip approximates full case folding (e.g. ß/ẞ, Kelvin sign).
function portablePathIdentity(path: string): string {
  return path.normalize('NFC').toUpperCase().toLowerCase()
}

function validatePath(path: string): void {
  const segments = path.split('/')
  if (
    pluginRelativePathError(path) ||
    path.includes('\\') ||
    Buffer.byteLength(path, 'utf8') > MAX_PATH_BYTES ||
    segments.length > MAX_PATH_DEPTH ||
    segments.some((segment) => {
      // Why: HFS+ ignores these code points and NTFS 8.3 names alias `.git`.
      const name = portablePathIdentity(segment).replace(
        /[\u200c-\u200f\u202a-\u202e\u206a-\u206f\ufeff]/g,
        ''
      )
      return name === '.git' || /^\.?git~[0-9]+$/.test(name)
    })
  ) {
    throw new Error(`unsafe plugin path: ${path}`)
  }
}

/** Parses `git ls-tree -r -t -l -z` output; anything but plain files and directories is refused. */
export function parsePluginGitTree(bytes: Buffer): PluginGitTreeEntry[] {
  const entries: PluginGitTreeEntry[] = []
  let totalBytes = 0
  for (const record of parsePluginGitRecords(bytes, true)) {
    if (record.mode === '040000' && record.type === 'tree' && record.size === null) {
      entries.push({ kind: 'tree', path: record.path })
      continue
    }
    if (record.mode === '040000' || record.type !== 'blob' || record.size === null) {
      throw new Error('invalid plugin Git entry mode, type or size')
    }
    const size = record.size
    totalBytes += size
    if (!Number.isSafeInteger(size) || totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
      throw new Error(`plugin exceeds the ${MAX_PLUGIN_TOTAL_BYTES}-byte limit`)
    }
    entries.push({
      kind: 'blob',
      path: record.path,
      object: record.object,
      size,
      executable: record.mode === '100755'
    })
  }
  return entries
}

/** Parses a listing without sizes, as a blobless clone reports it; the blobs arrive later. */
export function parsePluginGitUnsizedTree(bytes: Buffer): PluginGitUnsizedTreeEntry[] {
  return parsePluginGitRecords(bytes, false).map((record) => {
    if (record.mode === '040000' && record.type === 'tree') {
      return { kind: 'tree', path: record.path }
    }
    if (record.mode === '040000' || record.type !== 'blob') {
      throw new Error('invalid plugin Git entry mode or type')
    }
    return {
      kind: 'blob',
      path: record.path,
      object: record.object,
      executable: record.mode === '100755'
    }
  })
}

type PluginGitTreeRecord = {
  mode: string
  type: string
  object: string
  /** The blob's size; null for a tree or for a listing without sizes. */
  size: number | null
  path: string
}

/** Reads the listing's entries and refuses the paths a plugin tree may never carry. */
function parsePluginGitRecords(bytes: Buffer, sized: boolean): PluginGitTreeRecord[] {
  if (bytes.length > TREE_METADATA_MAX_BYTES) {
    throw new Error('plugin Git tree metadata exceeds its size limit')
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  if (text && !text.endsWith('\0')) {
    throw new Error('truncated plugin Git tree metadata')
  }
  const records = text ? text.slice(0, -1).split('\0') : []
  if (records.length > MAX_PLUGIN_FILES) {
    throw new Error(`plugin exceeds the ${MAX_PLUGIN_FILES}-entry limit`)
  }
  const parsed: PluginGitTreeRecord[] = []
  const kinds = new Map<string, 'tree' | 'blob'>()
  const portablePaths = new Set<string>()
  for (const record of records) {
    const match = sized
      ? /^(040000|100644|100755) (tree|blob) ([0-9a-f]{40}) +(-|[0-9]+)\t(.+)$/s.exec(record)
      : /^(040000|100644|100755) (tree|blob) ([0-9a-f]{40})\t(.+)$/s.exec(record)
    if (!match) {
      throw new Error('plugin Git trees cannot contain symlinks, submodules or unknown entries')
    }
    const [, mode, type, object] = match
    // Why: a listing without sizes carries no size column, so its path is the last group.
    const sizeText = sized ? match[4] : undefined
    const path = sized ? match[5] : match[4]
    validatePath(path)
    const identity = portablePathIdentity(path)
    if (portablePaths.has(identity)) {
      throw new Error(`colliding plugin paths: ${path}`)
    }
    portablePaths.add(identity)
    const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : null
    if (parent !== null && kinds.get(parent) !== 'tree') {
      throw new Error(`missing directory in plugin Git tree: ${path}`)
    }
    const size = sizeText === undefined || sizeText === '-' ? null : Number(sizeText)
    kinds.set(path, type === 'tree' ? 'tree' : 'blob')
    parsed.push({ mode, type, object, size, path })
  }
  return parsed
}

/** Splits `git cat-file --batch` output, requesting each distinct blob once in entry order. */
export function readPluginGitBatchBlobs(
  bytes: Buffer,
  entries: readonly PluginGitTreeEntry[]
): Map<string, Buffer> {
  const blobs = new Map<string, Buffer>()
  let offset = 0
  for (const entry of entries) {
    if (entry.kind !== 'blob' || blobs.has(entry.object)) {
      continue
    }
    const end = bytes.indexOf(10, offset)
    if (end < offset || end - offset > 128) {
      throw new Error('missing plugin Git blob header')
    }
    if (bytes.subarray(offset, end).toString('ascii') !== `${entry.object} blob ${entry.size}`) {
      throw new Error('plugin Git blob identity or size changed')
    }
    const start = end + 1
    const next = start + entry.size
    if (next >= bytes.length || bytes[next] !== 10) {
      throw new Error('truncated plugin Git blob')
    }
    blobs.set(entry.object, bytes.subarray(start, next))
    offset = next + 1
  }
  if (offset !== bytes.length) {
    throw new Error('unexpected trailing plugin Git blob data')
  }
  return blobs
}

/** Writes a commit's exact blobs without `checkout`, so no filter, hook or attribute runs.
 *  With a `blobFetcher` the clone holds no blobs yet: only the ones this tree names are fetched. */
export async function materializePluginGitTree(input: {
  repository: string
  commit: string
  destination: string
  /** Plugin directory inside the repository; only its subtree is written. */
  path?: string
  // Why injected: the CLI has no main-process Git runner.
  git: PluginGitBytesRunner
  /** Present for a blobless clone, whose blobs are fetched on demand. */
  blobFetcher?: PluginGitObjectFetcher
}): Promise<void> {
  if (input.path !== undefined && !isPluginRepositoryPath(input.path)) {
    throw new Error(`unsafe plugin repository path: ${input.path}`)
  }
  const options = { cwd: input.repository, timeoutMs: PLUGIN_GIT_TREE_TIMEOUT_MS }
  const blobless = input.blobFetcher !== undefined
  const metadata = await input.git(
    blobless
      ? pluginGitUnsizedTreeArgs(input.commit, input.path)
      : pluginGitTreeArgs(input.commit, input.path),
    {
      ...options,
      maxBytes: TREE_METADATA_MAX_BYTES,
      // Why offline: a listing must never fetch a blob it only wanted to measure.
      ...(blobless ? { env: offlineGitEnv() } : {})
    }
  )
  const entries = blobless
    ? await fetchPluginGitTreeBlobs(input, parsePluginGitUnsizedTree(metadata))
    : parsePluginGitTree(metadata)
  const objects = [
    ...new Set(entries.flatMap((entry) => (entry.kind === 'blob' ? [entry.object] : [])))
  ]
  const data = objects.length
    ? await input.git(['cat-file', '--batch'], {
        ...options,
        maxBytes: MAX_PLUGIN_TOTAL_BYTES + MAX_PLUGIN_FILES * 128,
        stdin: `${objects.join('\n')}\n`,
        ...(blobless ? { env: offlineGitEnv() } : {})
      })
    : Buffer.alloc(0)
  const blobs = readPluginGitBatchBlobs(data, entries)
  for (const entry of entries) {
    const target = join(input.destination, ...entry.path.split('/'))
    if (entry.kind === 'tree') {
      await mkdir(target)
      continue
    }
    const bytes = blobs.get(entry.object)
    if (!bytes || bytes.length !== entry.size) {
      throw new Error('missing plugin Git blob')
    }
    await writeFile(target, bytes, { flag: 'wx', mode: entry.executable ? 0o755 : 0o644 })
  }
}

/** Object ids per fetch; the command line stays well under the Windows limit. */
const PLUGIN_GIT_BLOB_FETCH_MAX_OBJECTS = 512

/** Fetches the tree's blobs and measures them, as a blobless clone reports neither. */
async function fetchPluginGitTreeBlobs(
  input: {
    repository: string
    git: PluginGitBytesRunner
    blobFetcher?: PluginGitObjectFetcher
  },
  listing: readonly PluginGitUnsizedTreeEntry[]
): Promise<PluginGitTreeEntry[]> {
  const fetcher = input.blobFetcher
  if (!fetcher) {
    throw new Error('missing plugin Git blob fetcher')
  }
  const objects = [
    ...new Set(listing.flatMap((entry) => (entry.kind === 'blob' ? [entry.object] : [])))
  ]
  for (let index = 0; index < objects.length; index += PLUGIN_GIT_BLOB_FETCH_MAX_OBJECTS) {
    await fetcher.fetchObjects(objects.slice(index, index + PLUGIN_GIT_BLOB_FETCH_MAX_OBJECTS))
  }
  const sizes = await readPluginGitBlobSizes(input, objects)
  const entries: PluginGitTreeEntry[] = []
  let totalBytes = 0
  for (const entry of listing) {
    if (entry.kind === 'tree') {
      entries.push(entry)
      continue
    }
    const size = sizes.get(entry.object)
    if (size === undefined) {
      throw new Error('missing plugin Git blob')
    }
    totalBytes += size
    if (totalBytes > MAX_PLUGIN_TOTAL_BYTES) {
      throw new Error(`plugin exceeds the ${MAX_PLUGIN_TOTAL_BYTES}-byte limit`)
    }
    entries.push({ ...entry, size })
  }
  return entries
}

/** The fetched blobs' sizes; a blob the fetch did not deliver is refused. */
async function readPluginGitBlobSizes(
  input: { repository: string; git: PluginGitBytesRunner },
  objects: readonly string[]
): Promise<Map<string, number>> {
  if (objects.length === 0) {
    return new Map()
  }
  const listing = await input.git(['cat-file', '--batch-check=%(objectname) %(objectsize)'], {
    cwd: input.repository,
    timeoutMs: PLUGIN_GIT_TREE_TIMEOUT_MS,
    maxBytes: objects.length * 128,
    stdin: `${objects.join('\n')}\n`,
    // Why offline: a missing blob must fail, not be fetched past the download cap.
    env: offlineGitEnv()
  })
  const sizes = new Map<string, number>()
  for (const line of listing.toString('utf8').split('\n')) {
    const match = /^([0-9a-f]{40}) ([0-9]+)$/.exec(line.trim())
    if (match) {
      sizes.set(match[1], Number(match[2]))
    }
  }
  if (sizes.size !== objects.length) {
    throw new Error('missing plugin Git blob')
  }
  return sizes
}

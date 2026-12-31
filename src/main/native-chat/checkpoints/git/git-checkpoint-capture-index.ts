import { createHash } from 'node:crypto'
import {
  link,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  utimes,
  writeFile
} from 'node:fs/promises'
import path from 'node:path'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import {
  CHECKPOINT_INDEX_CONFIG,
  runCheckpointGit,
  type CheckpointGitTarget
} from './git-checkpoint-env'
import type { LookedDirtyFiles } from './git-checkpoint-capture-look'
import {
  noLongerStaged,
  parseCaptureIndexMeta,
  type CaptureIndexLocation,
  type CaptureIndexMeta
} from './git-checkpoint-index-staleness'

const DIRECTORY = 'orca-checkpoint-indexes'
const IDLE_MS = 14 * 24 * 60 * 60 * 1000
const MAX_INDEXES = 256
const LIST_MAX_BUFFER = 16 * 1024 * 1024
const EVICT_INTERVAL_MS = 10 * 60_000
const MAX_EVICT_ROOTS = 64
const lastEvictByRoot = new Map<string, number>()
/** A background pass runs outside the workspace lock, so it can meet a capture of its chat in one directory. */
const queueByDirectory = new Map<string, Promise<void>>()

function noteRootEvicted(root: string, now: number): void {
  if (lastEvictByRoot.has(root)) {
    lastEvictByRoot.delete(root)
  } else if (lastEvictByRoot.size >= MAX_EVICT_ROOTS) {
    const oldest = lastEvictByRoot.keys().next().value
    if (oldest !== undefined) {
      lastEvictByRoot.delete(oldest)
    }
  }
  lastEvictByRoot.set(root, now)
}

export class StaleCaptureIndexError extends Error {
  constructor() {
    super('stale checkpoint capture index')
    this.name = 'StaleCaptureIndexError'
  }
}

/** Stands in for HEAD's tree in a repository without commits; Git knows it without storing it. */
const emptyTreeOid = (tree: string): string =>
  tree.length === 64
    ? '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321'
    : '4b825dc642cb6eb9a060e54bf8d69288fbee4904'

const shortHash = (value: string): string =>
  createHash('sha256').update(value).digest('hex').slice(0, 12)

const scopeOf = (checkpointRef: string): string =>
  checkpointRef.slice(0, checkpointRef.lastIndexOf('/') + 1)

const scopeDirectoryPrefix = (scopeRefPrefix: string): string => `${shortHash(scopeRefPrefix)}-`

export const captureIndexStoreRoot = (gitCommonDir: string): string =>
  path.join(gitCommonDir, DIRECTORY)

export function locateCaptureIndex(input: {
  gitCommonDir: string
  checkpointRef: string
  cwd: string
}): CaptureIndexLocation {
  const scope = scopeOf(input.checkpointRef)
  return {
    scope,
    cwd: input.cwd,
    directory: path.join(
      captureIndexStoreRoot(input.gitCommonDir),
      `${scopeDirectoryPrefix(scope)}${shortHash(input.cwd)}`
    )
  }
}

export async function removeCaptureIndexesForScopes(
  gitCommonDir: string,
  scopeRefPrefixes: Iterable<string>
): Promise<void> {
  const root = captureIndexStoreRoot(gitCommonDir)
  const prefixes = [...scopeRefPrefixes].map(scopeDirectoryPrefix)
  if (prefixes.length === 0) {
    return
  }
  try {
    const entries = await readdir(root)
    await Promise.all(
      entries
        .filter((entry) => prefixes.some((prefix) => entry.startsWith(prefix)))
        .map((entry) =>
          rm(path.join(root, entry), { recursive: true, force: true }).catch(() => {})
        )
    )
  } catch {
    // Missing store root or permission error is non-fatal during cleanup.
  }
}

export {
  captureIndexFingerprint,
  lastGitConfigValue,
  parseGitBool
} from './git-checkpoint-capture-config'

/** Without its meta file a kept index is ignored, and the next save replaces it. */
export async function dropCaptureIndex(location: CaptureIndexLocation): Promise<void> {
  await rm(path.join(location.directory, 'meta.json'), { force: true })
}

export type ClaimedCaptureIndex = {
  tree: string
  /** Whether entries were changed to follow HEAD, so an earlier look at the kept index no longer holds. */
  updated: boolean
  /** False when Git lost a blob the index needs; never rejects. */
  blobsExist: true | Promise<boolean>
}

export async function claimCaptureIndex(input: {
  target: CheckpointGitTarget
  location: CaptureIndexLocation
  fingerprint: string
  topLevel: string
  prefix: string
  /** Absent in a repository without commits. */
  head: string | undefined
  indexFile: string
  env: NodeJS.ProcessEnv
  looked: LookedDirtyFiles | undefined
}): Promise<ClaimedCaptureIndex | undefined> {
  try {
    const { directory } = input.location
    const meta = await runKeyedSerializedOperation(queueByDirectory, directory, async () => {
      const kept = parseCaptureIndexMeta(await readFile(path.join(directory, 'meta.json'), 'utf8'))
      if (kept) {
        // Git replaces index files instead of writing into them, so the kept one outlives a capture that runs out of time.
        await link(path.join(directory, `index.${kept.tree}`), input.indexFile)
      }
      return kept
    })
    if (
      !meta ||
      meta.scope !== input.location.scope ||
      meta.cwd !== input.location.cwd ||
      meta.fingerprint !== input.fingerprint
    ) {
      return undefined
    }
    const head = input.head ?? emptyTreeOid(meta.tree)
    const looked = input.looked?.tree === meta.tree ? input.looked : undefined
    const diff =
      looked?.headDiff !== undefined
        ? { stdout: looked.headDiff }
        : await runCheckpointGit(
            { ...input.target, cwd: input.topLevel },
            ['diff-tree', '-r', '-z', '--raw', '--no-abbrev', '--no-renames', meta.tree, head],
            { maxBuffer: LIST_MAX_BUFFER }
          )
    const fields = diff.stdout.split('\0')
    const updates: string[] = []
    const candidates: { path: string; oid: string }[] = []
    const kept = new Set<string>()
    for (let i = 0; i + 1 < fields.length; i += 2) {
      const [oldMode = '', newMode = '', oldOid = '', newOid = ''] = fields[i]!.slice(1).split(' ')
      const entryPath = fields[i + 1]!
      if (entryPath.includes('\uFFFD')) {
        return undefined
      }
      if (
        !entryPath.startsWith(input.prefix) ||
        oldMode === '000000' ||
        (oldMode === '160000' && newMode === '000000')
      ) {
        updates.push(
          newMode === '000000' ? `0 ${oldOid}\t${entryPath}` : `${newMode} ${newOid}\t${entryPath}`
        )
      } else if (newMode === '000000') {
        candidates.push({ path: entryPath, oid: oldOid })
      } else if (oldMode !== '160000') {
        kept.add(oldOid)
      }
    }
    if (candidates.length > 0) {
      const paths = candidates.map((entry) => entry.path)
      const dropped = await (looked?.noLongerStaged ??
        noLongerStaged(input.target, input.topLevel, paths))
      if (!dropped) {
        return undefined
      }
      for (const entry of candidates) {
        if (dropped.has(entry.path)) {
          updates.push(`0 ${entry.oid}\t${entry.path}`)
        } else {
          kept.add(entry.oid)
        }
      }
    }
    if (updates.length > 0) {
      const info = await stat(input.indexFile)
      const indexTime = Math.floor(info.mtimeMs / 1000)
      if (indexTime <= 0) {
        return undefined
      }
      await runCheckpointGit(
        { ...input.target, cwd: input.topLevel },
        [...CHECKPOINT_INDEX_CONFIG, 'update-index', '-z', '--index-info'],
        { stdin: `${updates.join('\0')}\0`, env: input.env }
      )
      await utimes(input.indexFile, indexTime, indexTime)
    }
    return {
      tree: meta.tree,
      updated: updates.length > 0,
      blobsExist:
        kept.size === 0 ||
        blobsExist({ ...input.target, cwd: input.topLevel }, kept).catch(() => false)
    }
  } catch {
    return undefined
  }
}

async function blobsExist(target: CheckpointGitTarget, oids: ReadonlySet<string>) {
  const objects = await runCheckpointGit(
    target,
    ['cat-file', '--batch-check=%(objectname) %(objecttype)'],
    { stdin: `${[...oids].join('\n')}\n`, maxBuffer: Math.max(oids.size * 128, 65_536) }
  )
  const present = new Set(objects.stdout.split(/\r?\n/))
  return [...oids].every((oid) => present.has(`${oid} blob`))
}

type SavedCaptureIndex = {
  location: CaptureIndexLocation
  indexFile: string
  tree: string
  fingerprint: string
}

/** False when no reusable index was kept. */
export const saveCaptureIndex = (input: SavedCaptureIndex): Promise<boolean> =>
  runKeyedSerializedOperation(queueByDirectory, input.location.directory, () =>
    replaceCaptureIndex(input)
  )

async function replaceCaptureIndex(input: SavedCaptureIndex): Promise<boolean> {
  const { directory } = input.location
  const root = path.dirname(directory)
  let saved = false
  try {
    const existed = await stat(directory).then(
      () => true,
      () => false
    )
    if (!existed) {
      await mkdir(directory, { recursive: true })
    }
    const indexName = `index.${input.tree}`
    await rename(input.indexFile, path.join(directory, indexName))
    const metaFile = path.join(directory, 'meta.json')
    await writeFile(
      `${metaFile}.tmp`,
      JSON.stringify({
        scope: input.location.scope,
        cwd: input.location.cwd,
        tree: input.tree,
        fingerprint: input.fingerprint
      } satisfies CaptureIndexMeta),
      'utf8'
    )
    await rename(`${metaFile}.tmp`, metaFile)
    saved = true
    const dirEntries = await readdir(directory)
    await Promise.all(
      dirEntries
        .filter((entry) => entry.startsWith('index.') && entry !== indexName)
        .map((entry) => rm(path.join(directory, entry), { force: true }).catch(() => {}))
    )
    const now = Date.now()
    if (existed && now - (lastEvictByRoot.get(root) ?? 0) < EVICT_INTERVAL_MS) {
      return saved
    }
    noteRootEvicted(root, now)
    const rootEntries = (await readdir(root)).filter(
      (entry) => path.join(root, entry) !== directory
    )
    const stats = await Promise.all(
      rootEntries.map(async (entry) => {
        try {
          const info = await stat(path.join(root, entry))
          return { entry, at: info.mtimeMs }
        } catch {
          return { entry, at: 0 }
        }
      })
    )
    const stale = stats
      .toSorted((left, right) => right.at - left.at)
      .filter((other, index) => index >= MAX_INDEXES - 1 || now - other.at > IDLE_MS)
    await Promise.all(
      stale.map(({ entry }) =>
        rm(path.join(root, entry), { recursive: true, force: true }).catch(() => {})
      )
    )
  } catch {
    // Keeping a scratch index is purely an optimization; failure is non-fatal.
  } finally {
    await rm(input.indexFile, { force: true }).catch(() => {})
  }
  return saved
}

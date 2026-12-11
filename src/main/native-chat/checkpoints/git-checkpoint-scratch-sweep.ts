import { randomUUID } from 'node:crypto'
import { lstat, mkdtemp, readdir, rm } from 'node:fs/promises'
import path from 'node:path'

/** Safely exceeds every checkpoint capture/restore timeout so in-flight runs are never disturbed. */
export const STALE_CHECKPOINT_SCRATCH_AGE_MS = 10 * 60_000
export const SCRATCH_SWEEP_INTERVAL_MS = 10 * 60_000
const MAX_SWEEP_ROOTS = 64

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const CAPTURE_SCRATCH_FILE_RE = new RegExp(
  `^orca-checkpoint-index-(${UUID_PATTERN})(?:\\.lock|\\.keep)?$`,
  'i'
)
const RESTORE_SCRATCH_FILE_RE = new RegExp(
  `^orca-restore-(?:(?:index|attrs)-(${UUID_PATTERN})(?:\\.lock)?|(?:core-attrs|ckpt-core-attrs)-(${UUID_PATTERN}))$`,
  'i'
)
const PRIVATE_OBJDIR_PREFIX = 'tmp_objdir-orca-checkpoint-'

const lastSweepByRoot = new Map<string, number>()
const activeScratchTokens = new Set<string>()

function noteRootSwept(root: string, now: number): void {
  if (lastSweepByRoot.has(root)) {
    lastSweepByRoot.delete(root)
  } else if (lastSweepByRoot.size >= MAX_SWEEP_ROOTS) {
    const oldest = lastSweepByRoot.keys().next().value
    if (oldest !== undefined) {
      lastSweepByRoot.delete(oldest)
    }
  }
  lastSweepByRoot.set(root, now)
}

/** Register an in-flight capture/restore scratch token so sibling sweeps in this process never delete its files. */
export function trackActiveCheckpointScratchToken(token: string): () => void {
  const normalized = token.toLowerCase()
  activeScratchTokens.add(normalized)
  return () => {
    activeScratchTokens.delete(normalized)
  }
}

function extractScratchToken(name: string): string | null {
  const captureMatch = CAPTURE_SCRATCH_FILE_RE.exec(name)
  if (captureMatch?.[1]) {
    return captureMatch[1].toLowerCase()
  }
  const restoreMatch = RESTORE_SCRATCH_FILE_RE.exec(name)
  const restoreToken = restoreMatch?.[1] ?? restoreMatch?.[2]
  return restoreToken ? restoreToken.toLowerCase() : null
}

export function isOrcaCheckpointScratchFileName(name: string): boolean {
  return extractScratchToken(name) !== null
}

export function isOrcaCheckpointPrivateObjdirName(name: string): boolean {
  return name.startsWith(PRIVATE_OBJDIR_PREFIX) && name.length > PRIVATE_OBJDIR_PREFIX.length
}

/** Use the newest of mtime, ctime, and birthtime so a freshly seeded index whose mtime was backdated
 *  to match `.git/index` (racy-git preservation) is never mistaken for a stale orphan across processes. */
function latestEntryTimestampMs(info: {
  mtimeMs: number
  ctimeMs: number
  birthtimeMs: number
}): number {
  return Math.max(
    info.mtimeMs,
    Number.isFinite(info.ctimeMs) ? info.ctimeMs : 0,
    Number.isFinite(info.birthtimeMs) ? info.birthtimeMs : 0
  )
}

/** Best-effort throttled sweep of orphaned Orca scratch index/lock/objdir files under `gitCommonDir`.
 *  Leaves active in-process tokens, recently created/backdated files, symlinks, `.git/index*`, and
 *  still-locked files untouched. */
export async function sweepStaleCheckpointScratch(
  gitCommonDir: string,
  options: {
    excludeToken?: string
    now?: number
    maxAgeMs?: number
    force?: boolean
  } = {}
): Promise<number> {
  const now = options.now ?? Date.now()
  const maxAgeMs = options.maxAgeMs ?? STALE_CHECKPOINT_SCRATCH_AGE_MS
  const rootKey = path.resolve(gitCommonDir)
  if (!options.force) {
    const last = lastSweepByRoot.get(rootKey)
    if (last !== undefined && now - last < SCRATCH_SWEEP_INTERVAL_MS) {
      return 0
    }
  }
  noteRootSwept(rootKey, now)

  let removed = 0
  const excludeToken = options.excludeToken?.toLowerCase()

  const rootEntries = await readdir(gitCommonDir).catch((): string[] => [])
  await Promise.all(
    rootEntries.map(async (entry) => {
      const token = extractScratchToken(entry)
      if (!token) {
        return
      }
      if (token === excludeToken || activeScratchTokens.has(token)) {
        return
      }
      const entryPath = path.join(gitCommonDir, entry)
      const info = await lstat(entryPath).catch(() => null)
      if (!info?.isFile() || now - latestEntryTimestampMs(info) < maxAgeMs) {
        return
      }
      // Recheck active tokens after awaiting lstat in case a sibling claimed or registered meanwhile.
      if (activeScratchTokens.has(token)) {
        return
      }
      try {
        await rm(entryPath, { force: true })
        removed += 1
      } catch {
        // A hung child (e.g. pending Windows filter-driver I/O) may still hold the handle.
      }
    })
  )

  const objectsDir = path.join(gitCommonDir, 'objects')
  const objectEntries = await readdir(objectsDir).catch((): string[] => [])
  await Promise.all(
    objectEntries.map(async (entry) => {
      if (!isOrcaCheckpointPrivateObjdirName(entry)) {
        return
      }
      const entryPath = path.join(objectsDir, entry)
      const info = await lstat(entryPath).catch(() => null)
      if (!info?.isDirectory() || now - latestEntryTimestampMs(info) < maxAgeMs) {
        return
      }
      try {
        await rm(entryPath, { recursive: true, force: true })
        removed += 1
      } catch {
        // Non-fatal: retry on a future sweep once handles release.
      }
    })
  )

  return removed
}

/** Allocate private per-capture scratch paths under `gitCommonDir`, sweep stale orphans, and keep
 *  the token pinned until `cleanup()` finishes so concurrent sibling sweeps cannot remove live files. */
export async function allocateCaptureScratch(gitCommonDir: string): Promise<{
  tempIndexPath: string
  keptIndexPath: string
  sharedObjects: string
  privateObjects: string
  privateLfs: string
  cleanup: () => Promise<void>
}> {
  const token = randomUUID()
  const releaseToken = trackActiveCheckpointScratchToken(token)
  await sweepStaleCheckpointScratch(gitCommonDir, { excludeToken: token }).catch(() => {})
  const tempIndexPath = path.join(gitCommonDir, `orca-checkpoint-index-${token}`)
  const keptIndexPath = `${tempIndexPath}.keep`
  const sharedObjects = path.join(gitCommonDir, 'objects')
  let privateObjects: string
  try {
    privateObjects = await mkdtemp(path.join(sharedObjects, 'tmp_objdir-orca-checkpoint-'))
  } catch (error) {
    releaseToken()
    throw error
  }
  const privateLfs = path.join(privateObjects, 'lfs')
  return {
    tempIndexPath,
    keptIndexPath,
    sharedObjects,
    privateObjects,
    privateLfs,
    cleanup: async () => {
      try {
        await Promise.all([
          rm(tempIndexPath, { force: true }).catch(() => {}),
          rm(`${tempIndexPath}.lock`, { force: true }).catch(() => {}),
          rm(keptIndexPath, { force: true }).catch(() => {}),
          rm(privateObjects, { recursive: true, force: true }).catch(() => {})
        ])
      } finally {
        releaseToken()
      }
    }
  }
}

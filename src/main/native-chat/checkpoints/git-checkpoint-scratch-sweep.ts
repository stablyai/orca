import { lstat, readdir, rm } from 'node:fs/promises'
import path from 'node:path'

/** Safely exceeds every checkpoint capture/restore timeout so in-flight runs are never disturbed. */
export const STALE_CHECKPOINT_SCRATCH_AGE_MS = 10 * 60_000
export const SCRATCH_SWEEP_INTERVAL_MS = 10 * 60_000
const MAX_SWEEP_ROOTS = 64

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const CAPTURE_SCRATCH_FILE_RE = new RegExp(
  `^orca-checkpoint-index-${UUID_PATTERN}(?:\\.lock|\\.keep)?$`,
  'i'
)
const RESTORE_SCRATCH_FILE_RE = new RegExp(
  `^orca-restore-(?:(?:index|attrs)-${UUID_PATTERN}(?:\\.lock)?|(?:core-attrs|ckpt-core-attrs)-${UUID_PATTERN})$`,
  'i'
)
const PRIVATE_OBJDIR_PREFIX = 'tmp_objdir-orca-checkpoint-'

const lastSweepByRoot = new Map<string, number>()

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

export function isOrcaCheckpointScratchFileName(name: string): boolean {
  return CAPTURE_SCRATCH_FILE_RE.test(name) || RESTORE_SCRATCH_FILE_RE.test(name)
}

export function isOrcaCheckpointPrivateObjdirName(name: string): boolean {
  return name.startsWith(PRIVATE_OBJDIR_PREFIX) && name.length > PRIVATE_OBJDIR_PREFIX.length
}

/** Best-effort throttled sweep of orphaned Orca scratch index/lock/objdir files under `gitCommonDir`.
 *  Leaves fresh concurrent files, symlinks, `.git/index*`, and still-locked files untouched. */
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
      if (!isOrcaCheckpointScratchFileName(entry)) {
        return
      }
      if (excludeToken && entry.toLowerCase().includes(excludeToken)) {
        return
      }
      const entryPath = path.join(gitCommonDir, entry)
      const info = await lstat(entryPath).catch(() => null)
      if (!info?.isFile() || now - info.mtimeMs < maxAgeMs) {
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
      if (!info?.isDirectory() || now - info.mtimeMs < maxAgeMs) {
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

import { lstat, readdir, rm } from 'node:fs/promises'
import path from 'node:path'

/** Safely exceeds every checkpoint capture/restore timeout so in-flight runs are never disturbed. */
const STALE_CHECKPOINT_SCRATCH_AGE_MS = 10 * 60_000
const SCRATCH_SWEEP_INTERVAL_MS = 10 * 60_000

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const SCRATCH_FILE_RE = new RegExp(
  `^orca-(?:checkpoint-(?:index|clock)|restore-(?:index|attrs))-${UUID_PATTERN}\\.lock$`
)

const SCRATCH_DIR_RE = new RegExp(`^orca-restore-checkout-${UUID_PATTERN}$`)
export const PRIVATE_OBJDIR_PREFIX = 'tmp_objdir-orca-checkpoint-'

/** Folder names a capture still uses: a network disk's clock can make a new folder look stale. */
export const privateObjdirsInUse = new Set<string>()

const lastSweepByRoot = new Map<string, number>()

/** Throttled sweep of orphaned Orca scratch `.lock` files, restore checkout folders, and private
 *  `objects/tmp_objdir-orca-checkpoint-*` dirs older than ten minutes, which Git before 2.35 never expires. */
export async function sweepStaleCheckpointScratch(gitCommonDir: string): Promise<void> {
  const now = Date.now()
  const rootKey = path.resolve(gitCommonDir)
  const last = lastSweepByRoot.get(rootKey)
  if (last !== undefined && now - last < SCRATCH_SWEEP_INTERVAL_MS) {
    return
  }
  lastSweepByRoot.set(rootKey, now)

  const objectsDir = path.join(gitCommonDir, 'objects')
  const [rootEntries, objectEntries] = await Promise.all([
    readdir(gitCommonDir).catch((): string[] => []),
    readdir(objectsDir).catch((): string[] => [])
  ])
  await Promise.all(
    rootEntries.map(async (entry) => {
      const isScratchDir = SCRATCH_DIR_RE.test(entry)
      if (!isScratchDir && !SCRATCH_FILE_RE.test(entry)) {
        return
      }
      const entryPath = path.join(gitCommonDir, entry)
      const info = await lstat(entryPath).catch(() => null)
      if (!info || !(isScratchDir ? info.isDirectory() : info.isFile())) {
        return
      }
      if (now - info.mtimeMs >= STALE_CHECKPOINT_SCRATCH_AGE_MS) {
        await rm(entryPath, { recursive: isScratchDir, force: true }).catch(() => {})
      }
    })
  )
  // One subfolder at a time: a recursive rm queues every file at once and starves other file work.
  for (const entry of objectEntries) {
    if (!entry.startsWith(PRIVATE_OBJDIR_PREFIX)) {
      continue
    }
    const entryPath = path.join(objectsDir, entry)
    const info = await lstat(entryPath).catch(() => null)
    if (
      info?.isDirectory() &&
      now - info.mtimeMs >= STALE_CHECKPOINT_SCRATCH_AGE_MS &&
      !privateObjdirsInUse.has(entry)
    ) {
      for (const child of await readdir(entryPath).catch((): string[] => [])) {
        await rm(path.join(entryPath, child), { recursive: true, force: true }).catch(() => {})
      }
      await rm(entryPath, { recursive: true, force: true }).catch(() => {})
    }
  }
}

import { lstat, readdir, rm } from 'node:fs/promises'
import path from 'node:path'

/** Safely exceeds every checkpoint capture/restore timeout so in-flight runs are never disturbed. */
const STALE_CHECKPOINT_SCRATCH_AGE_MS = 10 * 60_000
const SCRATCH_SWEEP_INTERVAL_MS = 10 * 60_000

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const SCRATCH_FILE_RE = new RegExp(
  `^orca-(?:checkpoint-(?:index|clock)|restore-(?:index|attrs))-${UUID_PATTERN}\\.lock$`
)

const lastSweepByRoot = new Map<string, number>()

/** Throttled sweep of orphaned Orca scratch `.lock` files under `gitCommonDir` older than ten minutes.
 *  Orphaned `objects/tmp_objdir-*` dirs are left to `git prune`, which already expires them. */
export async function sweepStaleCheckpointScratch(gitCommonDir: string): Promise<void> {
  const now = Date.now()
  const rootKey = path.resolve(gitCommonDir)
  const last = lastSweepByRoot.get(rootKey)
  if (last !== undefined && now - last < SCRATCH_SWEEP_INTERVAL_MS) {
    return
  }
  lastSweepByRoot.set(rootKey, now)

  const rootEntries = await readdir(gitCommonDir).catch((): string[] => [])
  await Promise.all(
    rootEntries.map(async (entry) => {
      if (!SCRATCH_FILE_RE.test(entry)) {
        return
      }
      const entryPath = path.join(gitCommonDir, entry)
      const info = await lstat(entryPath).catch(() => null)
      if (!info?.isFile()) {
        return
      }
      if (now - info.mtimeMs >= STALE_CHECKPOINT_SCRATCH_AGE_MS) {
        await rm(entryPath, { force: true }).catch(() => {})
      }
    })
  )
}

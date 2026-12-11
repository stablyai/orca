import { randomUUID } from 'node:crypto'
import { lstat, mkdtemp, readdir, rm } from 'node:fs/promises'
import path from 'node:path'

/** Safely exceeds every checkpoint capture/restore timeout so in-flight runs are never disturbed. */
const STALE_CHECKPOINT_SCRATCH_AGE_MS = 10 * 60_000
const SCRATCH_SWEEP_INTERVAL_MS = 10 * 60_000

const UUID_PATTERN = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const SCRATCH_FILE_RE = new RegExp(
  `^orca-(?:checkpoint-index|restore-(?:index|attrs|core-attrs|ckpt-core-attrs))-(${UUID_PATTERN})(?:\\.lock|\\.keep)?$`
)

const lastSweepByRoot = new Map<string, number>()
const activeScratchTokens = new Set<string>()

/** Register an in-flight capture/restore scratch token so sibling sweeps in this process never delete its files. */
export function trackActiveCheckpointScratchToken(token: string): () => void {
  activeScratchTokens.add(token)
  return () => {
    activeScratchTokens.delete(token)
  }
}

/** Throttled sweep of orphaned Orca scratch files under `gitCommonDir` older than ten minutes whose token is not active in this process.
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
      const token = SCRATCH_FILE_RE.exec(entry)?.[1]
      if (!token || activeScratchTokens.has(token)) {
        return
      }
      const entryPath = path.join(gitCommonDir, entry)
      const info = await lstat(entryPath).catch(() => null)
      if (!info?.isFile()) {
        return
      }
      // ctime/birthtime count too: the seed backdates the scratch index mtime and a claim renames an old cached index.
      const newestMs = Math.max(info.mtimeMs, info.ctimeMs, info.birthtimeMs)
      if (now - newestMs >= STALE_CHECKPOINT_SCRATCH_AGE_MS) {
        await rm(entryPath, { force: true }).catch(() => {})
      }
    })
  )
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
  const sharedObjects = path.join(gitCommonDir, 'objects')
  const privateObjects = await mkdtemp(path.join(sharedObjects, 'tmp_objdir-orca-checkpoint-'))
  const token = randomUUID()
  const releaseToken = trackActiveCheckpointScratchToken(token)
  void sweepStaleCheckpointScratch(gitCommonDir)
  const tempIndexPath = path.join(gitCommonDir, `orca-checkpoint-index-${token}`)
  const keptIndexPath = `${tempIndexPath}.keep`
  const privateLfs = path.join(privateObjects, 'lfs')
  return {
    tempIndexPath,
    keptIndexPath,
    sharedObjects,
    privateObjects,
    privateLfs,
    cleanup: async () => {
      await Promise.all([
        rm(tempIndexPath, { force: true }).catch(() => {}),
        rm(`${tempIndexPath}.lock`, { force: true }).catch(() => {}),
        rm(keptIndexPath, { force: true }).catch(() => {}),
        rm(privateObjects, { recursive: true, force: true }).catch(() => {})
      ])
      releaseToken()
    }
  }
}

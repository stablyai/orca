import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { PackIndexMaintenanceOutcome } from '../../../../shared/git/maintenance/repo-pack-index-maintenance-policy'
import { isFileMissing } from '../../../../shared/errors/errno-code'
import { findHeldLockGitBlocker } from './repo-pack-index-git-blocker'
import {
  isHeldLockIndexEnabled,
  reportHeldLockIndexAttempt,
  type HeldLockIndexAttempt,
  type HeldLockIndexBlocker
} from './repo-pack-index-held-lock-policy'
import { listPackStore } from './repo-pack-index-listing'
import { swapPackIndex, type SwapResult } from './repo-pack-index-swap'
import { hasActiveGcPid } from './repo-pack-repack-guards'

// Below this, waiting for Git's own maintenance costs less than a second full index write.
export const HELD_LOCK_UNINDEXED_PACK_THRESHOLD = 512
// Shorter runs finish by themselves, and the ordinary job then indexes everything.
const HELD_LOCK_MIN_AGE_MS = 10 * 60_000

type HeldLockArgs = {
  repoPath: string
  commonDir: string
  isWsl: boolean
  hasPackBitmap: boolean
  env: NodeJS.ProcessEnv
  signal: AbortSignal
  canWrite: () => boolean
}

// With the option off, one look per clone is enough to learn whether it would help.
const measuredWhileOff = new Set<string>()

/**
 * Git's own maintenance can hold its lock for hours, and new packs stay unindexed the whole time.
 * Build the index beside the store, then publish it only if Git has not published one meanwhile.
 */
export async function refreshPackIndexUnderHeldLock(
  args: HeldLockArgs
): Promise<PackIndexMaintenanceOutcome> {
  const { commonDir, signal } = args
  const enabled = isHeldLockIndexEnabled()
  if (!enabled && measuredWhileOff.has(commonDir)) {
    return 'deferred'
  }
  const lock = await stat(join(commonDir, 'objects', 'maintenance.lock')).catch(
    (error: unknown) => {
      if (isFileMissing(error)) {
        return undefined
      }
      throw error
    }
  )
  const lockAgeMs = lock ? Date.now() - lock.mtimeMs : 0
  if (!lock || lockAgeMs < HELD_LOCK_MIN_AGE_MS) {
    return 'deferred'
  }
  const listing = await listPackStore(join(commonDir, 'objects', 'pack'))
  if (listing.unindexed + listing.skippedOlder < HELD_LOCK_UNINDEXED_PACK_THRESHOLD) {
    return 'deferred'
  }
  const startedAt = performance.now()
  const report = (
    outcome: HeldLockIndexAttempt['outcome'],
    blockedBy?: HeldLockIndexBlocker
  ): void => {
    if (!enabled) {
      measuredWhileOff.add(commonDir)
    }
    reportHeldLockIndexAttempt({
      repoKey: commonDir,
      enabled,
      outcome,
      ...(blockedBy ? { blockedBy } : {}),
      unindexedPacks: listing.unindexed + listing.skippedOlder,
      lockAgeMs,
      elapsedMs: performance.now() - startedAt
    })
  }
  const blocker: HeldLockIndexBlocker | undefined =
    args.isWsl || process.platform === 'win32'
      ? 'platform'
      : args.hasPackBitmap
        ? 'pack_bitmap'
        : (await hasActiveGcPid(commonDir))
          ? 'gc_running'
          : ((await findHeldLockGitBlocker(args.repoPath, args.env, signal)) ??
            (listing.unindexed < HELD_LOCK_UNINDEXED_PACK_THRESHOLD ? 'older_packs' : undefined))
  if (signal.aborted || !args.canWrite()) {
    return 'deferred'
  }
  if (blocker || !enabled) {
    report(blocker ? 'blocked' : 'would_write', blocker)
    return 'deferred'
  }
  let result: SwapResult
  try {
    result = await swapPackIndex(args, listing)
  } catch (error) {
    if (!signal.aborted) {
      report('failed')
    }
    throw error
  }
  if (result === 'cancelled') {
    return 'deferred'
  }
  if (typeof result === 'object') {
    report('blocked', result.blockedBy)
    // The failure cooldown stops a busy clone from rebuilding a large index over and over.
    return 'failed'
  }
  report(result)
  return result === 'written' ? 'written' : 'failed'
}

import { posix, win32 } from 'node:path'
import { BoundedMap } from '../../../../shared/collections/bounded-map'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import type { PackIndexMaintenanceOutcome } from '../../../../shared/git/maintenance/repo-pack-index-maintenance-policy'
import type { RefMaintenanceSpan } from '../../../../shared/git/maintenance/repo-ref-maintenance-policy'
import {
  PACK_INDEX_TIMEOUT_MS,
  clearRepoPackIndexProbeCache,
  isPackStoreBelowThreshold,
  probeRepoPackIndexDirectoryCached,
  readRepoPackDirectoryStamp
} from './repo-pack-index-state'
import {
  hasActiveGcPid,
  hasActiveMaintenanceLock,
  isDefaultObjectsPath,
  normalizeRepoCommonDirKey,
  resolveCommonDirPath,
  withoutLegacyGitConfigEnv
} from './repo-pack-repack-guards'
import {
  awaitBoundedProcessTermination,
  isRepoPackRepackActive,
  verifyGitDirMatchesCommonDir
} from './repo-pack-repack-store'
import { refreshPackIndexUnderHeldLock } from './repo-pack-index-held-lock'
import { recheckSwappedPackIndex } from './repo-pack-index-swap'
import { dropBrokenPackIndex, recoverAbandonedPackIndexSwap } from './repo-pack-index-swap-recovery'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { offlineGitEnv } from '../../command-runner/git-environment/git-process-env'
import { hasRelocatingGitEnv } from '../../source-control/resolve-git-dir'
import { acquireGitCatFileBatchPoolSuspension } from '../../source-control/diffs/git-cat-file-batch-pool'

// Git's default auto-GC pack limit is 50; defer indexing until fragmentation is clear.
const PACK_INDEX_THRESHOLD = 64
const PACK_INDEX_FORCE_REFRESH_MS = 6 * 60 * 60_000

const indexedDirectories = new BoundedMap<string, { stamp: string; writtenAt: number }>({
  maxEntries: 64
})
// Track promisor repos whose follow-up MIDX refresh was skipped so the ordinary MIDX lane repairs even below 64 packs.
const pendingPromisorMidxRepairs = new BoundedMap<string, true>({ maxEntries: 256 })

function packIndexCacheKey(commonDir: string, wslDistro?: string): string {
  return `${wslDistro ? `wsl:${wslDistro}` : 'local'}::${normalizeRepoCommonDirKey(commonDir)}`
}

export function clearRepoPackIndexMaintenanceCache(): void {
  indexedDirectories.clear()
  pendingPromisorMidxRepairs.clear()
  clearRepoPackIndexProbeCache()
}

export function recordRepoPackDirectoryIndexed(
  commonDir: string,
  stamp: string,
  wslDistro?: string
): void {
  const key = packIndexCacheKey(commonDir, wslDistro)
  indexedDirectories.set(key, { stamp, writtenAt: Date.now() })
  pendingPromisorMidxRepairs.delete(key)
}

export function markPendingPromisorMidxRepair(commonDir: string, wslDistro?: string): void {
  pendingPromisorMidxRepairs.set(packIndexCacheKey(commonDir, wslDistro), true)
}

export function isUnsetGitConfigError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 1
}

type PackIndexMaintenanceArgs = {
  repoPath: string
  /** Common directory in the spelling the main process can open. */
  commonDir: string
  wslDistro?: string
  signal: AbortSignal
  span: RefMaintenanceSpan
  canWrite: () => boolean
  /** Authorized by the scheduler when a prior promisor repack left MIDX repair pending. */
  forceRepair?: boolean
}

export async function maintainRepoPackIndex(
  args: PackIndexMaintenanceArgs
): Promise<PackIndexMaintenanceOutcome> {
  const { signal, span } = args
  const outcome = (value: PackIndexMaintenanceOutcome): PackIndexMaintenanceOutcome => {
    span.setAttribute('git.pack_index_outcome', value)
    return value
  }
  if (signal.aborted) {
    return outcome('deferred')
  }
  if (hasRelocatingGitEnv()) {
    return outcome('protected')
  }
  const offlineEnv = offlineGitEnv()
  const routeOptions = {
    cwd: args.repoPath,
    ...(args.wslDistro ? { wslDistro: args.wslDistro } : { hostGit: true as const }),
    env: offlineEnv,
    admissionTier: 'background' as const
  }
  const gitOptions = { ...routeOptions, signal }
  // Held-lock swaps run only here, so only these stores can need the repairs.
  const canRepairSwap = !args.wslDistro && process.platform !== 'win32'
  try {
    if (canRepairSwap) {
      // Both run even with the option off or few packs left, so neither can strand a clone.
      await recoverAbandonedPackIndexSwap(args.commonDir)
      await recheckSwappedPackIndex(args.commonDir, () => hasActiveMaintenanceLock(args.commonDir))
    }
    if (
      !args.forceRepair &&
      !pendingPromisorMidxRepairs.has(packIndexCacheKey(args.commonDir, args.wslDistro)) &&
      (await isPackStoreBelowThreshold(args.commonDir, PACK_INDEX_THRESHOLD, signal).catch(
        () => false
      ))
    ) {
      return outcome('below_threshold')
    }
    // Re-resolve git-dir, common-dir, and objects path on every attempt (Git 2.25+ compatible) and reject redirected object stores.
    const { stdout: dirMetaOut } = await gitExecFileAsync(
      ['rev-parse', '--git-dir', '--git-common-dir', '--git-path', 'objects'],
      gitOptions
    )
    const [rawGitDir = '', rawCommonDir = '', rawObjectsDir = ''] = dirMetaOut.trim().split(/\r?\n/)
    if (!rawGitDir || !rawCommonDir || !rawObjectsDir) {
      return outcome('failed')
    }
    const pinnedGitDir = rawGitDir.trim()
    const pinnedObjectsDir = rawObjectsDir.trim()
    const commonDir = resolveCommonDirPath(args.repoPath, rawCommonDir.trim(), args.wslDistro)
    const hostGitDir = resolveCommonDirPath(args.repoPath, pinnedGitDir, args.wslDistro)
    const objectsDir = resolveCommonDirPath(args.repoPath, pinnedObjectsDir, args.wslDistro)
    if (!isDefaultObjectsPath(commonDir, objectsDir)) {
      return outcome('protected')
    }
    if (signal.aborted) {
      return outcome('deferred')
    }
    try {
      const { stdout } = await gitExecFileAsync(
        ['--git-dir', pinnedGitDir, 'config', '--bool', '--get', 'core.multiPackIndex'],
        { ...gitOptions, env: withoutLegacyGitConfigEnv(offlineEnv) }
      )
      const configured = stdout.trim()
      if (configured === 'false') {
        return outcome('opted_out')
      }
      if (configured !== 'true') {
        throw new Error('Unrecognized core.multiPackIndex config')
      }
    } catch (error) {
      if (!isUnsetGitConfigError(error)) {
        throw error
      }
    }
    if (signal.aborted) {
      return outcome('deferred')
    }
    const paths = isWindowsAbsolutePathLike(commonDir) ? win32 : posix
    const directory = paths.join(commonDir, 'objects', 'pack')
    // Git refuses to rewrite an index that names a deleted pack, so every later write would fail.
    if (canRepairSwap && (await dropBrokenPackIndex(directory).catch(() => false))) {
      span.setAttribute('git.pack_index_dropped_broken', true)
    }
    const stamp = await readRepoPackDirectoryStamp(directory)
    if (!stamp) {
      return outcome('below_threshold')
    }
    const key = packIndexCacheKey(commonDir, args.wslDistro)
    const needsPromisorRepair = Boolean(args.forceRepair) || pendingPromisorMidxRepairs.has(key)
    const previous = indexedDirectories.get(key)
    if (
      !needsPromisorRepair &&
      previous?.stamp === stamp &&
      Date.now() - previous.writtenAt < PACK_INDEX_FORCE_REFRESH_MS
    ) {
      return outcome('unchanged')
    }
    if (signal.aborted || !args.canWrite() || isRepoPackRepackActive(commonDir)) {
      return outcome('deferred')
    }
    const probe = await probeRepoPackIndexDirectoryCached(
      directory,
      stamp,
      PACK_INDEX_THRESHOLD,
      signal
    )
    span.setAttribute('git.pack_index_pack_count_floor', probe.packCountFloor)
    if (signal.aborted || !args.canWrite() || isRepoPackRepackActive(commonDir)) {
      return outcome('deferred')
    }
    if (probe.timedOut) {
      return outcome('probe_timed_out')
    }
    if (probe.protected || (needsPromisorRepair && probe.hasPackBitmap)) {
      pendingPromisorMidxRepairs.delete(key)
      return outcome('protected')
    }
    if (!needsPromisorRepair && probe.packCountFloor < PACK_INDEX_THRESHOLD) {
      return outcome('below_threshold')
    }
    if (await hasActiveMaintenanceLock(commonDir)) {
      span.setAttribute('git.pack_index_lock_held', true)
      return outcome(
        await refreshPackIndexUnderHeldLock({
          repoPath: args.repoPath,
          commonDir,
          isWsl: Boolean(args.wslDistro),
          hasPackBitmap: probe.hasPackBitmap,
          env: offlineEnv,
          signal,
          canWrite: () => args.canWrite() && !isRepoPackRepackActive(commonDir)
        })
      )
    }
    const startedAt = Date.now()
    // Git 2.20+: writes lookup metadata atomically without rewriting or deleting packs.
    // Revalidate directory stamp, commondir pointer, and locks inside beforeStart; suspend Windows batch workers only once admitted.
    const poolSuspension: { release?: () => void } = {}
    let admissionRefused = false
    let childTermination: Promise<void> | undefined
    const isSafeToWriteMidx = async (): Promise<boolean> => {
      if (signal.aborted || !args.canWrite() || isRepoPackRepackActive(commonDir)) {
        return false
      }
      const [currentStamp, pointerMatches, maintLock, gcPid] = await Promise.all([
        readRepoPackDirectoryStamp(directory).catch(() => undefined),
        verifyGitDirMatchesCommonDir(hostGitDir, commonDir, args.wslDistro),
        hasActiveMaintenanceLock(commonDir),
        hasActiveGcPid(commonDir)
      ])
      return currentStamp === stamp && pointerMatches && !maintLock && !gcPid
    }
    const releasePool = (): void => {
      const release = poolSuspension.release
      poolSuspension.release = undefined
      release?.()
    }
    try {
      // Pin `--object-dir` so a WSL guest login profile exporting `GIT_OBJECT_DIRECTORY` cannot redirect MIDX writes.
      await gitExecFileAsync(
        [
          '--git-dir',
          pinnedGitDir,
          'multi-pack-index',
          'write',
          `--object-dir=${pinnedObjectsDir}`
        ],
        {
          ...routeOptions,
          timeout: PACK_INDEX_TIMEOUT_MS,
          admissionSignal: signal,
          canStart: args.canWrite,
          beforeStart: async () => {
            if (!(await isSafeToWriteMidx())) {
              admissionRefused = true
              return false
            }
            if (process.platform === 'win32' && !poolSuspension.release) {
              const acquired = await acquireGitCatFileBatchPoolSuspension()
              if (!acquired.drained) {
                acquired.release()
                admissionRefused = true
                return false
              }
              poolSuspension.release = acquired.release
              if (!(await isSafeToWriteMidx())) {
                releasePool()
                admissionRefused = true
                return false
              }
            }
            admissionRefused = false
            return true
          },
          ...(process.platform === 'win32'
            ? {
                observeChildTermination: (ended: Promise<void>) => {
                  childTermination = ended
                }
              }
            : {})
        }
      )
    } catch (error) {
      if (admissionRefused || (error instanceof Error && error.name === 'AbortError')) {
        return outcome('deferred')
      }
      throw error
    } finally {
      await awaitBoundedProcessTermination(childTermination, undefined)
      releasePool()
    }
    const writtenStamp = await readRepoPackDirectoryStamp(directory).catch(() => undefined)
    // A racing new pack remains readable; the forced refresh bounds a missed directory change.
    pendingPromisorMidxRepairs.delete(key)
    if (writtenStamp) {
      indexedDirectories.set(key, { stamp: writtenStamp, writtenAt: Date.now() })
    }
    span.setAttribute('git.pack_index_write_ms', Date.now() - startedAt)
    return outcome('written')
  } catch (error) {
    if (signal.aborted || !args.canWrite()) {
      return outcome('deferred')
    }
    span.setAttribute('git.pack_index_error', String(error))
    return outcome('failed')
  }
}

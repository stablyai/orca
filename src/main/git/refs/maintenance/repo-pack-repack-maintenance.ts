import { isWslUncPath } from '#shared/file-access/wsl-paths'
import type { PackRepackMaintenanceOutcome } from '#shared/git/maintenance/repo-pack-index-maintenance-policy'
import type { RefMaintenanceSpan } from '#shared/git/maintenance/repo-ref-maintenance-policy'
import { wslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { offlineGitEnv } from '../../command-runner/git-environment/git-process-env'
import { hasRelocatingGitEnv } from '../../source-control/resolve-git-dir'
import {
  markPendingPromisorMidxRepair,
  recordRepoPackDirectoryIndexed
} from './repo-pack-index-maintenance'
import {
  probeRepoPackIndexDirectory,
  probeRepoPackIndexDirectoryCached,
  readRepoPackDirectoryStamp
} from './repo-pack-index-state'
import { readLateRepackFinish } from './repo-pack-repack-late-finish'
import { repackFailureCause, type PackRepackFacts } from './repo-pack-repack-policy'
import {
  hasActiveGcPid,
  hasActiveMaintenanceLock,
  hasCustomGitExecPath,
  hasRepoAlternates,
  isDefaultObjectsPath,
  resolveCommonDirPath,
  supportsGeometricMaintenance
} from './repo-pack-repack-guards'
import {
  isMappedDriveClassificationVerified,
  isRepoPackRepackActive,
  isRepackStoreSafeToWrite,
  readRepackStoreSnapshot
} from './repo-pack-repack-store'
import {
  probeRepackConfigAndOrigins,
  refreshPromisorMultiPackIndex,
  runAdmittedGeometricRepack
} from './repo-pack-repack-promisor-midx'
import { reclaimOrphanedMaintenanceLock } from './orphaned-maintenance-lock'

// Consolidate fragmented packfiles once MIDX alone leaves directory scans growing unboundedly.
export const PACK_REPACK_THRESHOLD = 128
// Allow consolidation under pack-index admission when severe fragmentation degrades Git latency during continuous agent work.
export const PACK_REPACK_SEVERE_THRESHOLD = 512

type PackRepackMaintenanceArgs = {
  repoPath: string
  wslDistro?: string
  signal: AbortSignal
  span: RefMaintenanceSpan
  canWrite: () => boolean
  /** When true (agent active on this repo), only repack at >= PACK_REPACK_SEVERE_THRESHOLD and skip 128..511. */
  severeOnly?: boolean
  allowShallow?: boolean
  /** Filled in as the attempt learns about the repo. */
  facts?: PackRepackFacts
  /** Reports the admitted writer's termination promise so shutdown can await exit. */
  onActiveWriter?: (termination: Promise<void>) => void
}

/** True when Git would not run as a plain host process on this repo: a deleting repack must never
 *  cross a WSL login shell, 9p or a mapped drive, or follow a redirected host environment. */
function leavesPlainHostGit(args: PackRepackMaintenanceArgs): boolean {
  return Boolean(
    args.wslDistro ||
    isWslUncPath(args.repoPath) ||
    wslDistroForPath(args.repoPath) ||
    hasRelocatingGitEnv() ||
    hasCustomGitExecPath()
  )
}

export async function repackRepoPacks(
  args: PackRepackMaintenanceArgs
): Promise<PackRepackMaintenanceOutcome> {
  const { signal, span, facts = {} } = args
  const outcome = (value: PackRepackMaintenanceOutcome): PackRepackMaintenanceOutcome => {
    span.setAttribute('git.pack_repack_outcome', value)
    return value
  }
  const blocked = (
    value: PackRepackMaintenanceOutcome,
    blockedBy: NonNullable<PackRepackFacts['blockedBy']>
  ): PackRepackMaintenanceOutcome => {
    facts.blockedBy = blockedBy
    span.setAttribute('git.pack_repack_blocked_by', blockedBy)
    return outcome(value)
  }
  const deferred = (): boolean => signal.aborted || !args.canWrite()
  // Require a fresh drive classification without opening the drive before classifying WSL boundaries.
  if (deferred() || !(await isMappedDriveClassificationVerified(args.repoPath)) || deferred()) {
    return outcome('deferred')
  }
  if (leavesPlainHostGit(args)) {
    return outcome('protected')
  }
  const offlineEnv = offlineGitEnv()
  // Pin native host Git across every probe and writer so the binary and environment cannot change mid-attempt.
  const gitOptions = {
    cwd: args.repoPath,
    hostGit: true as const,
    env: offlineEnv,
    admissionTier: 'background' as const,
    signal
  }
  try {
    // Gate on the exact writer route's stable Git 2.56.0+ version first before invoking 2.31+ flags.
    const { stdout: versionStdout } = await gitExecFileAsync(['--version'], gitOptions)
    if (deferred()) {
      return outcome('deferred')
    }
    if (!supportsGeometricMaintenance(versionStdout.trim())) {
      return outcome('unsupported_git')
    }
    const { stdout: repoMetaOut } = await gitExecFileAsync(
      [
        'rev-parse',
        '--path-format=absolute',
        '--git-dir',
        '--git-common-dir',
        '--git-path',
        'objects',
        '--is-shallow-repository'
      ],
      gitOptions
    )
    const [rawGitDir = '', rawCommonDir = '', rawObjectsDir = '', shallowFlag = ''] = repoMetaOut
      .trim()
      .split(/\r?\n/)
    if (!rawGitDir || !rawCommonDir || !rawObjectsDir) {
      return outcome('failed')
    }
    if (
      !/^(?:true|false)$/.test(shallowFlag.trim()) ||
      !isDefaultObjectsPath(rawCommonDir.trim(), rawObjectsDir.trim())
    ) {
      return outcome('protected')
    }
    const pinnedGitDir = rawGitDir.trim()
    const commonDir = resolveCommonDirPath(args.repoPath, rawCommonDir.trim(), undefined)
    const hostGitDir = resolveCommonDirPath(args.repoPath, pinnedGitDir, undefined)
    // Reject native checkouts whose `.git` file points into a WSL UNC share or mapped WSL drive before reading store state.
    if (
      isWslUncPath(pinnedGitDir) ||
      isWslUncPath(commonDir) ||
      isWslUncPath(hostGitDir) ||
      wslDistroForPath(commonDir) ||
      wslDistroForPath(hostGitDir)
    ) {
      return outcome('protected')
    }
    if (
      deferred() ||
      !(await isMappedDriveClassificationVerified(commonDir)) ||
      isRepoPackRepackActive(commonDir) ||
      deferred()
    ) {
      return outcome('deferred')
    }
    if (await hasRepoAlternates(commonDir)) {
      return outcome('protected')
    }
    const { guards, originConfigPaths } = await probeRepackConfigAndOrigins({
      repoPath: args.repoPath,
      pinnedGitDir,
      env: offlineEnv,
      signal
    })
    const store = await readRepackStoreSnapshot(commonDir, hostGitDir, originConfigPaths)
    if (!store) {
      return outcome('deferred')
    }
    facts.shallow = shallowFlag.trim() === 'true' || store.shallowBoundary !== undefined
    if (facts.shallow && !args.allowShallow) {
      return blocked('protected', 'shallow')
    }
    if (guards.optedOut) {
      return outcome('opted_out')
    }
    if (guards.preciousObjects || guards.hasRepackFilter) {
      return outcome('protected')
    }
    if (deferred()) {
      return outcome('deferred')
    }
    if (await hasActiveGcPid(commonDir)) {
      return blocked('deferred', 'gc_pid')
    }
    if (!deferred() && (await reclaimOrphanedMaintenanceLock(commonDir))) {
      span.setAttribute('git.orphaned_maintenance_lock_removed', true)
    }
    if (await hasActiveMaintenanceLock(commonDir, facts)) {
      return blocked('deferred', 'maintenance_lock')
    }
    const stamp = await readRepoPackDirectoryStamp(store.directory)
    if (!stamp) {
      return outcome('below_threshold')
    }
    const probe = await probeRepoPackIndexDirectoryCached(
      store.directory,
      stamp,
      PACK_REPACK_THRESHOLD,
      signal
    )
    span.setAttribute('git.pack_repack_pack_count_floor', probe.eligiblePackCountFloor)
    const isPromisorRepo = probe.hasPromisorPacks || guards.isPartialClone
    facts.partialClone = isPromisorRepo
    if (isPromisorRepo) {
      span.setAttribute('git.pack_repack_has_promisor_packs', true)
    }
    if (deferred()) {
      return outcome('deferred')
    }
    if (probe.timedOut) {
      return outcome('probe_timed_out')
    }
    if (
      probe.protected ||
      probe.hasPackBitmap ||
      (!guards.multiPackIndexEnabled && probe.hasMultiPackIndex)
    ) {
      return outcome('protected')
    }
    if (probe.eligiblePackCountFloor < PACK_REPACK_THRESHOLD) {
      return outcome('below_threshold')
    }
    if (args.severeOnly) {
      if (probe.eligiblePackCountExact < PACK_REPACK_SEVERE_THRESHOLD) {
        return outcome('below_severe_threshold')
      }
      span.setAttribute('git.pack_repack_severe_fallback', true)
    }
    const startedAt = Date.now()
    const runResult = await runAdmittedGeometricRepack({
      repoPath: args.repoPath,
      pinnedGitDir,
      commonDir,
      env: offlineEnv,
      multiPackIndexEnabled: guards.multiPackIndexEnabled,
      signal,
      canWrite: args.canWrite,
      onActiveWriter: args.onActiveWriter,
      onWriterExited: () => {
        if (isPromisorRepo && guards.multiPackIndexEnabled) {
          markPendingPromisorMidxRepair(commonDir)
        }
      },
      isSafeToLaunch: async () => {
        if (
          deferred() ||
          isRepoPackRepackActive(commonDir) ||
          !(await isMappedDriveClassificationVerified(args.repoPath)) ||
          !(await isMappedDriveClassificationVerified(commonDir))
        ) {
          return false
        }
        return (
          !deferred() &&
          !wslDistroForPath(args.repoPath) &&
          !wslDistroForPath(commonDir) &&
          !wslDistroForPath(hostGitDir) &&
          (await isRepackStoreSafeToWrite(store, stamp))
        )
      }
    })
    if (runResult.status === 'refused') {
      const lockHeld = await hasActiveMaintenanceLock(commonDir, facts)
      return lockHeld ? blocked('deferred', 'maintenance_lock') : outcome('deferred')
    }
    if (runResult.status === 'detached') {
      facts.lateFinish = readLateRepackFinish(runResult.finished, store, probe, isPromisorRepo)
      return outcome(runResult.deadline ? 'failed' : 'deferred')
    }
    // Mark promisor MIDX coverage potentially incomplete immediately after writer exit so cancellations cannot drop the repair.
    if (isPromisorRepo && guards.multiPackIndexEnabled) {
      markPendingPromisorMidxRepair(commonDir)
    }
    const afterProbe = await probeRepoPackIndexDirectory(
      store.directory,
      PACK_REPACK_THRESHOLD,
      signal
    ).catch(() => undefined)
    facts.packsAfter = afterProbe?.timedOut ? undefined : afterProbe?.eligiblePackCountExact
    if (
      afterProbe &&
      !afterProbe.timedOut &&
      !afterProbe.protected &&
      afterProbe.eligiblePackCountExact >= probe.eligiblePackCountExact
    ) {
      return outcome('no_progress')
    }
    let midxCurrent = !isPromisorRepo
    if (isPromisorRepo && guards.multiPackIndexEnabled) {
      midxCurrent = await refreshPromisorMultiPackIndex({
        repoPath: args.repoPath,
        pinnedGitDir,
        store,
        env: offlineEnv,
        signal,
        canWrite: args.canWrite,
        onActiveWriter: args.onActiveWriter
      })
    }
    span.setAttribute('git.pack_repack_ms', Date.now() - startedAt)
    if (guards.multiPackIndexEnabled) {
      if (!midxCurrent) {
        return outcome('repacked_unindexed')
      }
      const finalStamp = await readRepoPackDirectoryStamp(store.directory).catch(() => undefined)
      if (finalStamp) {
        recordRepoPackDirectoryIndexed(commonDir, finalStamp)
      }
    }
    return outcome('repacked')
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError'
    if (aborted || deferred()) {
      return outcome('deferred')
    }
    span.setAttribute('git.pack_repack_error', String(error))
    return blocked('failed', repackFailureCause(error))
  }
}

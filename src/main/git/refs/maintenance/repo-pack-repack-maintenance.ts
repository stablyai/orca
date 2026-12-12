import { isWslUncPath } from '../../../../shared/file-access/wsl-paths'
import type { PackRepackMaintenanceOutcome } from '../../../../shared/git/maintenance/repo-pack-index-maintenance-policy'
import type { RefMaintenanceSpan } from '../../../../shared/git/maintenance/repo-ref-maintenance-policy'
import { wslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { offlineGitEnv } from '../../command-runner/git-environment/git-process-env'
import { hasRelocatingGitEnv } from '../../source-control/resolve-git-dir'
import { acquireGitCatFileBatchPoolSuspension } from '../../source-control/diffs/git-cat-file-batch-pool'
import {
  isUnsetGitConfigError,
  markPendingPromisorMidxRepair,
  recordRepoPackDirectoryIndexed
} from './repo-pack-index-maintenance'
import {
  probeRepoPackIndexDirectory,
  probeRepoPackIndexDirectoryCached,
  readRepoPackDirectoryStamp
} from './repo-pack-index-state'
import {
  REPACK_CONFIG_REGEXP,
  buildGeometricMaintenanceArgs,
  hasActiveGcPid,
  hasActiveMaintenanceLock,
  hasCustomGitExecPath,
  hasRepoAlternates,
  isDefaultObjectsPath,
  parseRepackConfigGuards,
  resolveCommonDirPath,
  supportsGeometricMaintenance,
  withoutLegacyGitConfigEnv
} from './repo-pack-repack-guards'
import {
  awaitBoundedProcessTermination,
  hasShallowFile,
  isMappedDriveClassificationVerified,
  isRepackStoreSafeToWrite,
  readRepackStoreSnapshot,
  refreshPromisorMultiPackIndex
} from './repo-pack-repack-promisor-midx'

// Consolidate fragmented packfiles once MIDX alone leaves directory scans growing unboundedly.
export const PACK_REPACK_THRESHOLD = 128

type PackRepackMaintenanceArgs = {
  repoPath: string
  wslDistro?: string
  signal: AbortSignal
  span: RefMaintenanceSpan
  canWrite: () => boolean
  /** Reports the admitted writer's termination promise so shutdown can await exit. */
  onActiveWriter?: (termination: Promise<void>) => void
}

export async function repackRepoPacks(
  args: PackRepackMaintenanceArgs
): Promise<PackRepackMaintenanceOutcome> {
  const { signal, span } = args
  const outcome = (value: PackRepackMaintenanceOutcome): PackRepackMaintenanceOutcome => {
    span.setAttribute('git.pack_repack_outcome', value)
    return value
  }
  const deferred = (): boolean => signal.aborted || !args.canWrite()
  if (deferred()) {
    return outcome('deferred')
  }
  // Require a fresh, successful drive classification without opening the drive before classifying WSL boundaries.
  if (!(await isMappedDriveClassificationVerified(args.repoPath)) || deferred()) {
    return outcome('deferred')
  }
  // Never run deleting geometric repacks across WSL login-shell/9p/mapped-drive boundaries or redirected host environments.
  if (
    args.wslDistro ||
    isWslUncPath(args.repoPath) ||
    wslDistroForPath(args.repoPath) ||
    hasRelocatingGitEnv() ||
    hasCustomGitExecPath()
  ) {
    return outcome('protected')
  }
  const offlineEnv = offlineGitEnv()
  const configProbeEnv = withoutLegacyGitConfigEnv(offlineEnv)
  // Pin native host Git across every probe and writer so the binary and environment cannot change mid-attempt.
  const routeOptions = {
    cwd: args.repoPath,
    hostGit: true as const,
    env: offlineEnv,
    admissionTier: 'background' as const
  }
  const gitOptions = { ...routeOptions, signal }
  let admissionRefused = false
  let writerLaunched = false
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
      shallowFlag.trim() !== 'false' ||
      !isDefaultObjectsPath(rawCommonDir.trim(), rawObjectsDir.trim())
    ) {
      return outcome('protected')
    }
    const pinnedGitDir = rawGitDir.trim()
    const commonDir = resolveCommonDirPath(args.repoPath, rawCommonDir.trim(), undefined)
    const hostGitDir = resolveCommonDirPath(args.repoPath, pinnedGitDir, undefined)
    if (deferred()) {
      return outcome('deferred')
    }
    if ((await hasRepoAlternates(commonDir)) || (await hasShallowFile(commonDir))) {
      return outcome('protected')
    }
    const store = await readRepackStoreSnapshot(commonDir, hostGitDir)
    if (!store) {
      return outcome('deferred')
    }
    let configOutput = ''
    try {
      const { stdout } = await gitExecFileAsync(
        ['--git-dir', pinnedGitDir, 'config', '--get-regexp', '-z', REPACK_CONFIG_REGEXP],
        { ...gitOptions, env: configProbeEnv }
      )
      configOutput = stdout
    } catch (error) {
      if (!isUnsetGitConfigError(error)) {
        throw error
      }
    }
    const guards = parseRepackConfigGuards(configOutput)
    if (guards.optedOut) {
      return outcome('opted_out')
    }
    if (guards.preciousObjects || guards.hasRepackFilter) {
      return outcome('protected')
    }
    if (
      deferred() ||
      (await hasActiveGcPid(commonDir)) ||
      (await hasActiveMaintenanceLock(commonDir))
    ) {
      return outcome('deferred')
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
    const startedAt = Date.now()
    const poolSuspension: { release?: () => void } = {}
    let childTermination: Promise<void> | undefined
    let treeTermination: Promise<void> | undefined
    const isSafeToLaunch = async (): Promise<boolean> => {
      if (deferred() || !(await isMappedDriveClassificationVerified(args.repoPath))) {
        return false
      }
      return (
        !deferred() &&
        !wslDistroForPath(args.repoPath) &&
        (await isRepackStoreSafeToWrite(store, stamp))
      )
    }
    const releasePoolSuspension = (): void => {
      const release = poolSuspension.release
      poolSuspension.release = undefined
      release?.()
    }
    try {
      // Disable child timeout (`noTimeout: true`) and worker-thread kill-on-loss (`spawnOnWorkerThread: false`) so Orca never strands objects/maintenance.lock.
      await gitExecFileAsync(
        ['--git-dir', pinnedGitDir, ...buildGeometricMaintenanceArgs(guards.multiPackIndexEnabled)],
        {
          ...routeOptions,
          noTimeout: true,
          spawnOnWorkerThread: false,
          admissionSignal: signal,
          canStart: args.canWrite,
          terminationBarrier: true,
          observeChildTermination: (ended) => {
            childTermination = ended
            args.onActiveWriter?.(ended)
          },
          observeTreeTermination: (verified) => {
            treeTermination = verified
          },
          beforeStart: async () => {
            if (!(await isSafeToLaunch())) {
              admissionRefused = true
              return false
            }
            if (!poolSuspension.release) {
              const acquired = await acquireGitCatFileBatchPoolSuspension()
              if (!acquired.drained) {
                acquired.release()
                admissionRefused = true
                return false
              }
              poolSuspension.release = acquired.release
            }
            if (!(await isSafeToLaunch())) {
              releasePoolSuspension()
              admissionRefused = true
              return false
            }
            admissionRefused = false
            writerLaunched = true
            return true
          }
        }
      )
    } finally {
      await awaitBoundedProcessTermination(childTermination, treeTermination)
      releasePoolSuspension()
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
    // Pre-spawn cancellations (beforeStart/canStart/admissionSignal) reject with AbortError; post-spawn failures never do.
    const aborted = error instanceof Error && error.name === 'AbortError'
    if (admissionRefused || aborted || (!writerLaunched && deferred())) {
      return outcome('deferred')
    }
    span.setAttribute('git.pack_repack_error', String(error))
    return outcome('failed')
  }
}

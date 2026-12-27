import { RefMaintenanceInterrupted } from '../../../../shared/git/maintenance/repo-ref-maintenance-policy'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { acquireGitCatFileBatchPoolSuspension } from '../../source-control/diffs/git-cat-file-batch-pool'
import { PACK_INDEX_TIMEOUT_MS, probeRepoPackIndexDirectory } from './repo-pack-index-state'
import {
  REPACK_CONFIG_PROBE_REGEXP,
  buildGeometricMaintenanceArgs,
  parseRepackConfigGuards,
  parseRepackConfigWithOrigins,
  withoutLegacyGitConfigEnv,
  type RepackConfigGuards
} from './repo-pack-repack-guards'
import {
  awaitBoundedProcessTermination,
  isRepackStoreSafeToWrite,
  markRepoPackRepackActive,
  type RepackStoreSnapshot
} from './repo-pack-repack-store'

export async function probeRepackConfigAndOrigins(args: {
  repoPath: string
  pinnedGitDir: string
  env: NodeJS.ProcessEnv
  signal: AbortSignal
}): Promise<{ guards: RepackConfigGuards; originConfigPaths: string[] }> {
  let configOutput = ''
  let originConfigPaths: string[] = []
  try {
    const { stdout } = await gitExecFileAsync(
      [
        '--git-dir',
        args.pinnedGitDir,
        'config',
        '--show-origin',
        '--get-regexp',
        '-z',
        REPACK_CONFIG_PROBE_REGEXP
      ],
      {
        cwd: args.repoPath,
        hostGit: true,
        env: withoutLegacyGitConfigEnv(args.env),
        admissionTier: 'background',
        signal: args.signal
      }
    )
    const parsed = parseRepackConfigWithOrigins(stdout, args.repoPath)
    configOutput = parsed.configOutput
    originConfigPaths = parsed.originConfigPaths
  } catch (error) {
    if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 1)) {
      throw error
    }
  }
  return { guards: parseRepackConfigGuards(configOutput), originConfigPaths }
}

export type AdmittedGeometricRepackArgs = {
  repoPath: string
  pinnedGitDir: string
  commonDir: string
  env: NodeJS.ProcessEnv
  multiPackIndexEnabled: boolean
  signal: AbortSignal
  canWrite: () => boolean
  isSafeToLaunch: () => Promise<boolean>
  onWriterExited?: () => void
  onActiveWriter?: (termination: Promise<void>) => void
}

export type AdmittedGeometricRepackResult =
  | { status: 'completed' }
  | { status: 'refused' }
  /** `finished` settles when Git exits, with its error if it failed. */
  | { status: 'detached'; deadline: boolean; finished: Promise<{ error?: unknown }> }

/**
 * Launch `git maintenance run --task=geometric-repack` without killing an admitted lock owner.
 * On POSIX, Git 2.56.0+ handles concurrent MIDX/cat-file readers safely without suspending the global batch pool.
 */
export async function runAdmittedGeometricRepack(
  args: AdmittedGeometricRepackArgs
): Promise<AdmittedGeometricRepackResult> {
  const poolSuspension: { release?: () => void } = {}
  let childTermination: Promise<void> | undefined
  let treeTermination: Promise<void> | undefined
  let releaseActiveStore: (() => void) | undefined
  let admissionRefused = false
  let writerLaunched = false
  let execSettled = false
  const releasePoolSuspension = (): void => {
    const release = poolSuspension.release
    poolSuspension.release = undefined
    release?.()
  }
  const execPromise = gitExecFileAsync(
    ['--git-dir', args.pinnedGitDir, ...buildGeometricMaintenanceArgs(args.multiPackIndexEnabled)],
    {
      cwd: args.repoPath,
      hostGit: true,
      env: args.env,
      admissionTier: 'background',
      noTimeout: true,
      spawnOnWorkerThread: false,
      admissionSignal: args.signal,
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
        if (!(await args.isSafeToLaunch())) {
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
        }
        if (!(await args.isSafeToLaunch())) {
          releasePoolSuspension()
          admissionRefused = true
          return false
        }
        admissionRefused = false
        writerLaunched = true
        releaseActiveStore = markRepoPackRepackActive(args.commonDir)
        return true
      }
    }
  )
  // Always keep this store fenced until the child exits, even when the scheduler's attempt deadline moves on.
  void execPromise
    .then(
      () => undefined,
      () => undefined
    )
    .finally(async () => {
      execSettled = true
      await awaitBoundedProcessTermination(childTermination, treeTermination)
      if (writerLaunched) {
        args.onWriterExited?.()
      }
      releasePoolSuspension()
      releaseActiveStore?.()
      releaseActiveStore = undefined
    })
  let waitDetached = false
  try {
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => {
        if (writerLaunched && !execSettled) {
          waitDetached = true
          releasePoolSuspension()
          resolve()
        }
      }
      args.signal.addEventListener('abort', onAbort, { once: true })
      execPromise.then(
        () => {
          args.signal.removeEventListener('abort', onAbort)
          resolve()
        },
        (error: unknown) => {
          args.signal.removeEventListener('abort', onAbort)
          reject(error)
        }
      )
    })
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError'
    if (
      admissionRefused ||
      aborted ||
      (!writerLaunched && (args.signal.aborted || !args.canWrite()))
    ) {
      return { status: 'refused' }
    }
    throw error
  } finally {
    if (!waitDetached) {
      await awaitBoundedProcessTermination(childTermination, treeTermination)
      releasePoolSuspension()
      releaseActiveStore?.()
      releaseActiveStore = undefined
    }
  }
  if (waitDetached) {
    return {
      status: 'detached',
      deadline:
        args.signal.reason instanceof RefMaintenanceInterrupted && args.signal.reason.deadline,
      finished: execPromise.then(
        () => ({}),
        (error: unknown) => ({ error })
      )
    }
  }
  return { status: 'completed' }
}

export type RefreshPromisorMidxArgs = {
  repoPath: string
  pinnedGitDir: string
  store: RepackStoreSnapshot
  env: NodeJS.ProcessEnv
  signal: AbortSignal
  canWrite: () => boolean
  onActiveWriter?: (termination: Promise<void>) => void
}

/**
 * Upstream `repack-midx.c:158-205` omits retained promisor packs from `--write-midx`.
 * Refresh MIDX after geometric repack, aborting if bitmaps, config/commondir edits, or locks appeared.
 */
export async function refreshPromisorMultiPackIndex(
  args: RefreshPromisorMidxArgs
): Promise<boolean> {
  if (args.signal.aborted || !args.canWrite()) {
    return false
  }
  const poolSuspension: { release?: () => void } = {}
  const releasePool = (): void => {
    const release = poolSuspension.release
    poolSuspension.release = undefined
    release?.()
  }
  const isSafeToRefresh = async (): Promise<boolean> => {
    if (args.signal.aborted || !args.canWrite()) {
      return false
    }
    const [storeOk, postProbe] = await Promise.all([
      isRepackStoreSafeToWrite(args.store, undefined),
      probeRepoPackIndexDirectory(args.store.directory, 1, args.signal).catch(() => undefined)
    ])
    return Boolean(
      storeOk &&
      postProbe &&
      !postProbe.timedOut &&
      !postProbe.protected &&
      !postProbe.hasPackBitmap
    )
  }
  let childExit: Promise<void> | undefined
  let treeExit: Promise<void> | undefined
  try {
    await gitExecFileAsync(['--git-dir', args.pinnedGitDir, 'multi-pack-index', 'write'], {
      cwd: args.repoPath,
      hostGit: true,
      env: args.env,
      admissionTier: 'background',
      timeout: PACK_INDEX_TIMEOUT_MS,
      admissionSignal: args.signal,
      canStart: args.canWrite,
      terminationBarrier: true,
      beforeStart: async () => {
        if (!(await isSafeToRefresh())) {
          return false
        }
        if (process.platform === 'win32' && !poolSuspension.release) {
          const acquired = await acquireGitCatFileBatchPoolSuspension()
          if (!acquired.drained) {
            acquired.release()
            return false
          }
          poolSuspension.release = acquired.release
          if (!(await isSafeToRefresh())) {
            releasePool()
            return false
          }
        }
        return true
      },
      observeChildTermination: (ended) => {
        childExit = ended
        args.onActiveWriter?.(ended)
      },
      observeTreeTermination: (verified) => {
        treeExit = verified
      }
    })
    return true
  } catch {
    return false
  } finally {
    await awaitBoundedProcessTermination(childExit, treeExit)
    releasePool()
  }
}

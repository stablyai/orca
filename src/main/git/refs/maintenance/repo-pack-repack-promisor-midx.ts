import { readFile, stat } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import { reverifyWslMappedDriveFromGate } from '../../../wsl/filesystem/wsl-mapped-drive-gate-checks'
import {
  wslMappedDriveLastKnownShare,
  wslMappedDriveLetterForCheck
} from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { noWslForMappedDrives } from '../../../wsl/filesystem/wsl-mapped-drive-verification'
import { gitExecFileAsync } from '../../command-runner/git-exec-file'
import { acquireGitCatFileBatchPoolSuspension } from '../../source-control/diffs/git-cat-file-batch-pool'
import { PACK_INDEX_TIMEOUT_MS } from './repo-pack-index-maintenance'
import {
  isMissingPackIndexPath,
  probeRepoPackIndexDirectory,
  readRepoPackDirectoryStamp
} from './repo-pack-index-state'
import {
  hasActiveGcPid,
  hasActiveMaintenanceLock,
  hasRepoAlternates,
  normalizeRepoCommonDirKey
} from './repo-pack-repack-guards'

// Cap post-exit termination wait so worker loss or an unverifiable tree can never hang forever.
const PROCESS_TREE_VERIFY_GRACE_MS = 5_000
// Match wsl-mapped-drive-verification's 5-minute freshness window.
const MAPPED_DRIVE_FRESH_MAX_AGE_MS = 5 * 60_000

/**
 * True when `path` is not on a Windows drive letter subject to WSL classification, or its latest
 * mapping classification succeeded (`lookup === 'read'`) and is fresh without opening the drive.
 */
export async function isMappedDriveClassificationVerified(
  path: string,
  now: () => number = Date.now
): Promise<boolean> {
  if (process.platform !== 'win32') {
    return true
  }
  const letter = wslMappedDriveLetterForCheck(path)
  if (!letter || noWslForMappedDrives()) {
    return true
  }
  await reverifyWslMappedDriveFromGate(path)
  const known = wslMappedDriveLastKnownShare(letter, MAPPED_DRIVE_FRESH_MAX_AGE_MS, now())
  return known !== null && known.lookup === 'read'
}

/** True when `<commonDir>/shallow` exists (or cannot be checked cleanly). */
export async function hasShallowFile(commonDir: string): Promise<boolean> {
  const pathLib = isWindowsAbsolutePathLike(commonDir) ? win32 : posix
  try {
    await stat(pathLib.join(commonDir, 'shallow'))
    return true
  } catch (error) {
    return !isMissingPackIndexPath(error)
  }
}

/** Bound both root and tree termination waits under one grace timer so worker loss or unverifiable trees can never hang forever. */
export async function awaitBoundedProcessTermination(
  childTermination: Promise<void> | undefined,
  treeTermination: Promise<void> | undefined
): Promise<void> {
  const pending = [childTermination, treeTermination].filter(
    (promise): promise is Promise<void> => promise !== undefined
  )
  if (pending.length === 0) {
    return
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      Promise.allSettled(pending),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, PROCESS_TREE_VERIFY_GRACE_MS)
        timer.unref?.()
      })
    ])
  } finally {
    clearTimeout(timer)
  }
}

/** Verify that `<hostGitDir>/commondir` (if present) still resolves to `expectedCommonDir`. */
export async function verifyGitDirMatchesCommonDir(
  hostGitDir: string,
  expectedCommonDir: string
): Promise<boolean> {
  const pathLib = isWindowsAbsolutePathLike(hostGitDir) ? win32 : posix
  const commonDirFile = pathLib.join(hostGitDir, 'commondir')
  try {
    const raw = (await readFile(commonDirFile, 'utf8')).trim()
    if (!raw) {
      return false
    }
    const resolved = pathLib.isAbsolute(raw) ? raw : pathLib.resolve(hostGitDir, raw)
    return normalizeRepoCommonDirKey(resolved) === normalizeRepoCommonDirKey(expectedCommonDir)
  } catch (error) {
    if (isMissingPackIndexPath(error)) {
      return normalizeRepoCommonDirKey(hostGitDir) === normalizeRepoCommonDirKey(expectedCommonDir)
    }
    return false
  }
}

export type RepackStoreSnapshot = {
  commonDir: string
  hostGitDir: string
  directory: string
  configPath: string
  worktreeConfigPath: string
  commonDirFilePath: string
  configStamp: string | undefined
  worktreeConfigStamp: string | undefined
  commonDirFileStamp: string | undefined
}

export async function readRepackStoreSnapshot(
  commonDir: string,
  hostGitDir: string
): Promise<RepackStoreSnapshot | null> {
  const paths = isWindowsAbsolutePathLike(commonDir) ? win32 : posix
  const gitDirPaths = isWindowsAbsolutePathLike(hostGitDir) ? win32 : posix
  const configPath = paths.join(commonDir, 'config')
  const worktreeConfigPath = gitDirPaths.join(hostGitDir, 'config.worktree')
  const commonDirFilePath = gitDirPaths.join(hostGitDir, 'commondir')
  const [configStamp, worktreeConfigStamp, commonDirFileStamp] = await Promise.all([
    readRepoPackDirectoryStamp(configPath),
    readRepoPackDirectoryStamp(worktreeConfigPath),
    readRepoPackDirectoryStamp(commonDirFilePath)
  ])
  // Confirm the stamped commondir pointer actually targets commonDir (not a swapped repo).
  if (!(await verifyGitDirMatchesCommonDir(hostGitDir, commonDir))) {
    return null
  }
  return {
    commonDir,
    hostGitDir,
    directory: paths.join(commonDir, 'objects', 'pack'),
    configPath,
    worktreeConfigPath,
    commonDirFilePath,
    configStamp,
    worktreeConfigStamp,
    commonDirFileStamp
  }
}

export async function isRepackStoreSafeToWrite(
  store: RepackStoreSnapshot,
  expectedPackStamp: string | undefined
): Promise<boolean> {
  const [
    curStamp,
    curCfg,
    curWtCfg,
    curCommon,
    pointerMatches,
    alternates,
    shallow,
    gcPid,
    maintLock
  ] = await Promise.all([
    expectedPackStamp !== undefined
      ? readRepoPackDirectoryStamp(store.directory).catch(() => undefined)
      : Promise.resolve(undefined),
    readRepoPackDirectoryStamp(store.configPath).catch(() => undefined),
    readRepoPackDirectoryStamp(store.worktreeConfigPath).catch(() => undefined),
    readRepoPackDirectoryStamp(store.commonDirFilePath).catch(() => undefined),
    verifyGitDirMatchesCommonDir(store.hostGitDir, store.commonDir),
    hasRepoAlternates(store.commonDir),
    hasShallowFile(store.commonDir),
    hasActiveGcPid(store.commonDir),
    hasActiveMaintenanceLock(store.commonDir)
  ])
  return (
    (expectedPackStamp === undefined || curStamp === expectedPackStamp) &&
    curCfg === store.configStamp &&
    curWtCfg === store.worktreeConfigStamp &&
    curCommon === store.commonDirFileStamp &&
    pointerMatches &&
    !alternates &&
    !shallow &&
    !gcPid &&
    !maintLock
  )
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

import { readFile } from 'node:fs/promises'
import { posix, win32 } from 'node:path'
import { isWindowsAbsolutePathLike } from '../../../../shared/file-access/cross-platform-path'
import {
  parseWslUncPath,
  toWindowsWslDrivePath,
  toWindowsWslPath
} from '../../../../shared/file-access/wsl-paths'
import { reverifyWslMappedDriveFromGate } from '../../../wsl/filesystem/wsl-mapped-drive-gate-checks'
import {
  wslMappedDriveLastKnownShare,
  wslMappedDriveLetterForCheck
} from '../../../wsl/filesystem/wsl-mapped-drive-last-known-read'
import { noWslForMappedDrives } from '../../../wsl/filesystem/wsl-mapped-drive-verification'
import { readRepoPackDirectoryStamp } from './repo-pack-index-state'
import {
  hasActiveGcPid,
  hasActiveMaintenanceLock,
  hasRepoAlternates,
  normalizeRepoCommonDirKey
} from './repo-pack-repack-guards'
import { isFileMissing } from '../../../../shared/errors/errno-code'

// Cap post-exit termination wait so worker loss or an unverifiable tree can never hang forever.
const PROCESS_TREE_VERIFY_GRACE_MS = 5_000
// Match wsl-mapped-drive-verification's 5-minute freshness window.
const MAPPED_DRIVE_FRESH_MAX_AGE_MS = 5 * 60_000
// Fence stores whose geometric repack writer is still running so a stalled repack cannot deadlock unrelated repos.
const activeRepackStores = new Set<string>()

export function isRepoPackRepackActive(commonDir: string): boolean {
  return activeRepackStores.has(normalizeRepoCommonDirKey(commonDir))
}

export function markRepoPackRepackActive(commonDir: string): () => void {
  const key = normalizeRepoCommonDirKey(commonDir)
  activeRepackStores.add(key)
  let released = false
  return () => {
    if (!released) {
      released = true
      activeRepackStores.delete(key)
    }
  }
}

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

/** Boundary commits of a shallow clone; undefined for a complete one. Compared as text because a repack rewrites the file unchanged. */
async function readShallowBoundary(commonDir: string): Promise<string | undefined> {
  const pathLib = isWindowsAbsolutePathLike(commonDir) ? win32 : posix
  try {
    return await readFile(pathLib.join(commonDir, 'shallow'), 'utf8')
  } catch (error) {
    if (isFileMissing(error)) {
      return undefined
    }
    throw error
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
  expectedCommonDir: string,
  wslDistro?: string
): Promise<boolean> {
  const pathLib = isWindowsAbsolutePathLike(hostGitDir) ? win32 : posix
  const commonDirFile = pathLib.join(hostGitDir, 'commondir')
  const effectiveDistro = wslDistro ?? parseWslUncPath(hostGitDir)?.distro
  try {
    const raw = (await readFile(commonDirFile, 'utf8')).trim()
    if (!raw) {
      return false
    }
    let resolved: string
    if (effectiveDistro && raw.startsWith('/') && !raw.startsWith('//')) {
      resolved = toWindowsWslDrivePath(raw) ?? toWindowsWslPath(raw, effectiveDistro)
    } else {
      resolved = pathLib.isAbsolute(raw) ? raw : pathLib.resolve(hostGitDir, raw)
    }
    return normalizeRepoCommonDirKey(resolved) === normalizeRepoCommonDirKey(expectedCommonDir)
  } catch (error) {
    if (isFileMissing(error)) {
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
  shallowBoundary: string | undefined
  extraConfigStamps: readonly { path: string; stamp: string | undefined }[]
}

export async function readRepackStoreSnapshot(
  commonDir: string,
  hostGitDir: string,
  extraConfigPaths: string[] = []
): Promise<RepackStoreSnapshot | null> {
  const paths = isWindowsAbsolutePathLike(commonDir) ? win32 : posix
  const gitDirPaths = isWindowsAbsolutePathLike(hostGitDir) ? win32 : posix
  const configPath = paths.join(commonDir, 'config')
  const worktreeConfigPath = gitDirPaths.join(hostGitDir, 'config.worktree')
  const commonDirFilePath = gitDirPaths.join(hostGitDir, 'commondir')
  const baseKeySet = new Set([
    normalizeRepoCommonDirKey(configPath),
    normalizeRepoCommonDirKey(worktreeConfigPath)
  ])
  const dedupedExtra: string[] = []
  const seenExtra = new Set<string>()
  for (const candidate of extraConfigPaths) {
    const key = normalizeRepoCommonDirKey(candidate)
    if (!baseKeySet.has(key) && !seenExtra.has(key)) {
      seenExtra.add(key)
      dedupedExtra.push(candidate)
    }
  }
  const [configStamp, worktreeConfigStamp, commonDirFileStamp, shallowBoundary, ...extraStamps] =
    await Promise.all([
      readRepoPackDirectoryStamp(configPath),
      readRepoPackDirectoryStamp(worktreeConfigPath),
      readRepoPackDirectoryStamp(commonDirFilePath),
      readShallowBoundary(commonDir),
      ...dedupedExtra.map((filePath) => readRepoPackDirectoryStamp(filePath).catch(() => undefined))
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
    commonDirFileStamp,
    shallowBoundary,
    extraConfigStamps: dedupedExtra.map((filePath, index) => ({
      path: filePath,
      stamp: extraStamps[index]
    }))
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
    shallowUnchanged,
    gcPid,
    maintLock,
    ...curExtraStamps
  ] = await Promise.all([
    expectedPackStamp !== undefined
      ? readRepoPackDirectoryStamp(store.directory).catch(() => undefined)
      : Promise.resolve(undefined),
    readRepoPackDirectoryStamp(store.configPath).catch(() => undefined),
    readRepoPackDirectoryStamp(store.worktreeConfigPath).catch(() => undefined),
    readRepoPackDirectoryStamp(store.commonDirFilePath).catch(() => undefined),
    verifyGitDirMatchesCommonDir(store.hostGitDir, store.commonDir),
    hasRepoAlternates(store.commonDir),
    readShallowBoundary(store.commonDir).then(
      (boundary) => boundary === store.shallowBoundary,
      () => false
    ),
    hasActiveGcPid(store.commonDir),
    hasActiveMaintenanceLock(store.commonDir),
    ...store.extraConfigStamps.map(({ path }) =>
      readRepoPackDirectoryStamp(path).catch(() => undefined)
    )
  ])
  const extraConfigsUnchanged = store.extraConfigStamps.every(
    ({ stamp }, index) => curExtraStamps[index] === stamp
  )
  return (
    (expectedPackStamp === undefined || curStamp === expectedPackStamp) &&
    curCfg === store.configStamp &&
    curWtCfg === store.worktreeConfigStamp &&
    curCommon === store.commonDirFileStamp &&
    extraConfigsUnchanged &&
    pointerMatches &&
    !alternates &&
    shallowUnchanged &&
    !gcPid &&
    !maintLock
  )
}

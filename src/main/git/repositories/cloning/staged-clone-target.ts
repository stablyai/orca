import { createHash, randomUUID } from 'node:crypto'
import { hostname } from 'node:os'
import { join } from 'node:path'
import { lstat, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import {
  claimCloneTarget,
  cleanupClaimedCloneTarget,
  type ClaimedCloneTarget
} from './repo-clone-path'

export const CLONE_TARGET_ALREADY_EXISTS_ERROR =
  'The clone folder already exists. Choose a different folder name.'

export class CloneTargetAlreadyExistsError extends Error {
  constructor() {
    super(CLONE_TARGET_ALREADY_EXISTS_ERROR)
    this.name = 'CloneTargetAlreadyExistsError'
  }
}

export type StagedCloneTarget = {
  stagingPath: string
  claimedTarget: ClaimedCloneTarget
}

// Defender and search indexers on Windows can hold freshly cloned trees for several seconds.
const WINDOWS_RENAME_RETRY_DELAYS_MS = [150, 300, 500, 1_000, 1_500, 2_000, 2_500, 3_000]
const MAX_STAGING_DIR_ATTEMPTS = 5
// Scopes dead-PID cleanup to this host's PID namespace so shared WSL/VM/SSH folders are never swept remotely.
export const STAGING_HOST_TAG = createHash('sha256')
  .update(`${hostname()}:${process.platform}`)
  .digest('hex')
  .slice(0, 6)
const STAGING_DIR_PATTERN = /^\.orca-clone-([0-9a-f]{6})-(\d+)-[0-9a-f]{8}$/
// Written inside a completed checkout whose final move failed so later restarts never reap it.
const PRESERVED_STAGING_MARKER = '.orca-clone-preserved'
const activeStagingPaths = new Set<string>()
const preservedStagingPaths = new Set<string>()

function isErrnoCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return isErrnoCode(error, 'EPERM')
  }
}

export async function cloneTargetExists(clonePath: string): Promise<boolean> {
  try {
    await lstat(clonePath)
    return true
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      return false
    }
    throw error
  }
}

export async function claimStagedCloneTarget(destination: string): Promise<StagedCloneTarget> {
  for (let attempt = 0; attempt < MAX_STAGING_DIR_ATTEMPTS; attempt += 1) {
    const stagingPath = join(
      destination,
      `.orca-clone-${STAGING_HOST_TAG}-${process.pid}-${randomUUID().slice(0, 8)}`
    )
    const claimedTarget = await claimCloneTarget(stagingPath)
    if (claimedTarget.canCleanup) {
      activeStagingPaths.add(stagingPath)
      return { stagingPath, claimedTarget }
    }
  }
  throw new Error('Could not create a staging directory for the clone.')
}

export async function cleanupActiveCloneTarget(
  gitTargetPath: string,
  claimedTarget: ClaimedCloneTarget,
  stagingPath: string | null,
  strict: boolean
): Promise<void> {
  try {
    await cleanupClaimedCloneTarget(gitTargetPath, claimedTarget, strict)
  } finally {
    if (stagingPath) {
      activeStagingPaths.delete(stagingPath)
    }
  }
}

/** Reaps the staging directory once a delayed tree-termination proof resolves after an unconfirmed cancel. */
export function scheduleCleanupAfterDelayedTreeTermination(
  treeTerminated: Promise<void>,
  gitTargetPath: string,
  claimedTarget: ClaimedCloneTarget,
  stagingPath: string | null,
  onCleaned?: () => void
): void {
  void treeTerminated.then(async () => {
    try {
      await cleanupClaimedCloneTarget(gitTargetPath, claimedTarget, true)
      onCleaned?.()
    } catch {
      /* dead-PID sweeper handles remnants after restart */
    } finally {
      if (stagingPath) {
        activeStagingPaths.delete(stagingPath)
      }
    }
  })
}

async function hasPreservedMarkerOrUnreadable(entryPath: string): Promise<boolean> {
  try {
    await lstat(join(entryPath, PRESERVED_STAGING_MARKER))
    return true
  } catch (error) {
    return !isErrnoCode(error, 'ENOENT')
  }
}

/** Removes leftover staging folders from dead processes on this host while keeping preserved checkouts and foreign runtimes intact. */
export async function pruneStaleStagedCloneTargets(destination: string): Promise<void> {
  let entries: string[]
  try {
    entries = await readdir(destination)
  } catch {
    return
  }
  for (const entry of entries) {
    const match = STAGING_DIR_PATTERN.exec(entry)
    if (!match || match[1] !== STAGING_HOST_TAG) {
      continue
    }
    const entryPath = join(destination, entry)
    if (activeStagingPaths.has(entryPath) || preservedStagingPaths.has(entryPath)) {
      continue
    }
    const ownerPid = Number(match[2])
    if (ownerPid === process.pid || isPidAlive(ownerPid)) {
      continue
    }
    const stats = await lstat(entryPath).catch(() => null)
    if (!stats?.isDirectory() || (await hasPreservedMarkerOrUnreadable(entryPath))) {
      continue
    }
    await rm(entryPath, { recursive: true, force: true }).catch(() => {})
  }
}

/** Publishes a completed staged clone into `clonePath`; preserves the checkout on non-conflict move failure. */
export async function publishOrPreserveStagedCloneTarget(
  staged: StagedCloneTarget,
  clonePath: string
): Promise<void> {
  try {
    await publishStagedCloneTarget(staged.stagingPath, clonePath)
  } catch (error) {
    if (error instanceof CloneTargetAlreadyExistsError) {
      await cleanupClaimedCloneTarget(staged.stagingPath, staged.claimedTarget)
      throw new Error(`Clone failed: ${error.message}`)
    }
    // Keep the finished checkout on disk across restarts if moving it failed so a completed download is not lost.
    preservedStagingPaths.add(staged.stagingPath)
    await writeFile(join(staged.stagingPath, PRESERVED_STAGING_MARKER), '').catch(() => {})
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(
      `Clone failed: downloaded to ${staged.stagingPath} but could not move to ${clonePath}: ${reason}`
    )
  } finally {
    activeStagingPaths.delete(staged.stagingPath)
  }
}

export async function publishStagedCloneTarget(
  stagingPath: string,
  clonePath: string
): Promise<void> {
  // POSIX rename refuses non-empty dirs, files, and symlinks atomically; pre-checking guards empty dirs too.
  if (await cloneTargetExists(clonePath)) {
    throw new CloneTargetAlreadyExistsError()
  }
  const retryDelays = process.platform === 'win32' ? WINDOWS_RENAME_RETRY_DELAYS_MS : []
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(stagingPath, clonePath)
      return
    } catch (error) {
      if (
        isErrnoCode(error, 'EEXIST') ||
        isErrnoCode(error, 'ENOTEMPTY') ||
        isErrnoCode(error, 'ENOTDIR')
      ) {
        throw new CloneTargetAlreadyExistsError()
      }
      if (
        process.platform === 'win32' &&
        (isErrnoCode(error, 'EPERM') || isErrnoCode(error, 'EACCES') || isErrnoCode(error, 'EBUSY'))
      ) {
        if (await cloneTargetExists(clonePath)) {
          throw new CloneTargetAlreadyExistsError()
        }
        if (attempt < retryDelays.length) {
          await delay(retryDelays[attempt])
          continue
        }
      }
      throw error
    }
  }
}

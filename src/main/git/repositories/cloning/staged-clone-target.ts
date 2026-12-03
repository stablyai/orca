import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { lstat, readdir, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import {
  claimCloneTarget,
  cleanupClaimedCloneTarget,
  type ClaimedCloneTarget
} from './repo-clone-path'
import { getStagingHostTag } from './staging-host-identity'

export { getStagingHostTag }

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
  /** Sibling sentinel outside the untrusted checkout; its presence positively marks an incomplete clone. */
  sentinelPath: string
  claimedTarget: ClaimedCloneTarget
}

// Defender and search indexers on Windows can hold freshly cloned trees for several seconds.
const WINDOWS_RENAME_RETRY_DELAYS_MS = [150, 300, 500, 1_000, 1_500, 2_000, 2_500, 3_000]
const MAX_STAGING_DIR_ATTEMPTS = 5
const STAGING_DIR_PATTERN = /^\.orca-clone-([0-9a-f]{8})-(\d+)-[0-9a-f]{8}$/
const STAGING_SENTINEL_SUFFIX = '.inflight'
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
  const hostTag = await getStagingHostTag()
  for (let attempt = 0; attempt < MAX_STAGING_DIR_ATTEMPTS; attempt += 1) {
    // When host/PID-namespace identity cannot be proven, omit the sweepable tag so foreign runtimes are never reaped.
    const name = hostTag
      ? `.orca-clone-${hostTag}-${process.pid}-${randomUUID().slice(0, 8)}`
      : `.orca-clone-local-${randomUUID().slice(0, 12)}`
    const stagingPath = join(destination, name)
    const claimedTarget = await claimCloneTarget(stagingPath)
    if (!claimedTarget.canCleanup) {
      continue
    }
    const sentinelPath = `${stagingPath}${STAGING_SENTINEL_SUFFIX}`
    try {
      await writeFile(sentinelPath, '', { flag: 'wx' })
    } catch (error) {
      await cleanupClaimedCloneTarget(stagingPath, claimedTarget)
      if (isErrnoCode(error, 'EEXIST')) {
        continue
      }
      throw error
    }
    activeStagingPaths.add(stagingPath)
    return { stagingPath, sentinelPath, claimedTarget }
  }
  throw new Error('Could not create a staging directory for the clone.')
}

async function removeInflightSentinel(sentinelPath: string): Promise<boolean> {
  try {
    await unlink(sentinelPath)
    return true
  } catch (error) {
    return isErrnoCode(error, 'ENOENT')
  }
}

export async function cleanupActiveCloneTarget(
  gitTargetPath: string,
  claimedTarget: ClaimedCloneTarget,
  staged: StagedCloneTarget | null,
  strict: boolean
): Promise<void> {
  try {
    await cleanupClaimedCloneTarget(gitTargetPath, claimedTarget, strict)
  } finally {
    if (staged) {
      // Confirm the folder is actually gone (strict=false swallows rm errors) before clearing the `.inflight` sentinel.
      const stillExists = await cloneTargetExists(staged.stagingPath).catch(() => true)
      if (!stillExists) {
        await removeInflightSentinel(staged.sentinelPath)
      }
      activeStagingPaths.delete(staged.stagingPath)
    }
  }
}

/** Reaps the staging directory once a delayed tree-termination proof resolves after an unconfirmed stop. */
export function scheduleCleanupAfterDelayedTreeTermination(
  treeTerminated: Promise<void>,
  gitTargetPath: string,
  claimedTarget: ClaimedCloneTarget,
  staged: StagedCloneTarget | null,
  onCleaned?: () => void
): void {
  void treeTerminated.then(async () => {
    try {
      await cleanupClaimedCloneTarget(gitTargetPath, claimedTarget, true)
      if (staged) {
        await removeInflightSentinel(staged.sentinelPath)
      }
      onCleaned?.()
    } catch {
      /* dead-PID sweeper handles remnants after restart */
    } finally {
      if (staged) {
        activeStagingPaths.delete(staged.stagingPath)
      }
    }
  })
}

/** Cleans up immediately when tree exit is proven, or defers cleanup until delayed termination proof arrives. */
export async function cleanupFailedCloneTargetWithTreeProof(args: {
  gitTargetPath: string
  claimedTarget: ClaimedCloneTarget
  staged: StagedCloneTarget | null
  cancelRequested: boolean
  treeTermination: { promise: Promise<void> | null; settled: boolean }
  waitForTreeTermination: (tree: Promise<void>) => Promise<boolean>
  onUnconfirmedCancelStop: () => void
  onDelayedCleaned?: () => void
}): Promise<void> {
  const { promise: pendingTree } = args.treeTermination
  if (pendingTree !== null && !args.treeTermination.settled) {
    if (args.cancelRequested) {
      if (!(await args.waitForTreeTermination(pendingTree))) {
        scheduleCleanupAfterDelayedTreeTermination(
          pendingTree,
          args.gitTargetPath,
          args.claimedTarget,
          args.staged,
          args.onDelayedCleaned
        )
        args.onUnconfirmedCancelStop()
        throw new Error('Could not confirm that Git stopped.')
      }
    } else {
      await Promise.resolve()
      if (!args.treeTermination.settled) {
        scheduleCleanupAfterDelayedTreeTermination(
          pendingTree,
          args.gitTargetPath,
          args.claimedTarget,
          args.staged
        )
        return
      }
    }
  }
  await cleanupActiveCloneTarget(
    args.gitTargetPath,
    args.claimedTarget,
    args.staged,
    args.cancelRequested
  )
}

/** Removes leftover incomplete staging folders from dead processes in this host+PID namespace. */
export async function pruneStaleStagedCloneTargets(destination: string): Promise<void> {
  const hostTag = await getStagingHostTag()
  if (!hostTag) {
    return
  }
  let entries: string[]
  try {
    entries = await readdir(destination)
  } catch {
    return
  }
  for (const entry of entries) {
    if (entry.endsWith(STAGING_SENTINEL_SUFFIX)) {
      const dirName = entry.slice(0, -STAGING_SENTINEL_SUFFIX.length)
      const match = STAGING_DIR_PATTERN.exec(dirName)
      if (!match || match[1] !== hostTag) {
        continue
      }
      const dirPath = join(destination, dirName)
      const ownerPid = Number(match[2])
      if (activeStagingPaths.has(dirPath) || ownerPid === process.pid || isPidAlive(ownerPid)) {
        continue
      }
      // Reap orphaned sentinel files whose staging folder is already gone.
      if (!(await cloneTargetExists(dirPath).catch(() => true))) {
        await removeInflightSentinel(join(destination, entry))
      }
      continue
    }
    const match = STAGING_DIR_PATTERN.exec(entry)
    if (!match || match[1] !== hostTag) {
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
    const sentinelPath = `${entryPath}${STAGING_SENTINEL_SUFFIX}`
    const [dirStats, sentinelStats] = await Promise.all([
      lstat(entryPath).catch(() => null),
      lstat(sentinelPath).catch(() => null)
    ])
    // Require a sibling regular `.inflight` sentinel outside the checkout; completed/preserved checkouts lack it.
    if (!dirStats?.isDirectory() || !sentinelStats?.isFile()) {
      continue
    }
    try {
      await rm(entryPath, { recursive: true, force: true })
      await removeInflightSentinel(sentinelPath)
    } catch {
      /* keep sentinel intact so a later sweep can retry */
    }
  }
}

/** Publishes a completed staged clone into `clonePath`; preserves the checkout on non-conflict move failure. */
export async function publishOrPreserveStagedCloneTarget(
  staged: StagedCloneTarget,
  clonePath: string
): Promise<void> {
  // Remove the sibling `.inflight` sentinel before moving so a completed checkout is durably non-prunable across restarts.
  const sentinelRemoved = await removeInflightSentinel(staged.sentinelPath)
  try {
    await publishStagedCloneTarget(staged.stagingPath, clonePath)
  } catch (error) {
    if (error instanceof CloneTargetAlreadyExistsError) {
      await cleanupClaimedCloneTarget(staged.stagingPath, staged.claimedTarget)
      if (!sentinelRemoved && !(await cloneTargetExists(staged.stagingPath).catch(() => true))) {
        await removeInflightSentinel(staged.sentinelPath)
      }
      throw new Error(`Clone failed: ${error.message}`)
    }
    preservedStagingPaths.add(staged.stagingPath)
    if (!sentinelRemoved) {
      // Fallback: rename sentinel off `.inflight` if unlink was blocked so restart sweeping still skips this checkout.
      await rename(staged.sentinelPath, `${staged.stagingPath}.preserved`).catch(() => {})
    }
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

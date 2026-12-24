import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { lstat, rename } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import {
  claimCloneTarget,
  cleanupClaimedCloneTarget,
  type ClaimedCloneTarget
} from './repo-clone-path'
import { errorMessage } from '../../../../shared/errors/error-message'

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

function isErrnoCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code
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
    const stagingPath = join(destination, `.orca-clone-${randomBytes(6).toString('hex')}`)
    const claimedTarget = await claimCloneTarget(stagingPath)
    if (!claimedTarget.canCleanup) {
      continue
    }
    return { stagingPath, claimedTarget }
  }
  throw new Error('Could not create a staging directory for the clone.')
}

/** Reaps the staging directory once a delayed tree-termination proof resolves after an unconfirmed stop. */
function scheduleCleanupAfterDelayedTreeTermination(
  treeTerminated: Promise<void>,
  gitTargetPath: string,
  claimedTarget: ClaimedCloneTarget,
  onCleaned?: () => void
): void {
  void treeTerminated.then(async () => {
    try {
      await cleanupClaimedCloneTarget(gitTargetPath, claimedTarget, true)
      onCleaned?.()
    } catch {
      /* leave unreachable staging dir intact rather than sweeping across restarts */
    }
  })
}

/** Cleans up immediately when tree exit is proven, or defers cleanup until delayed termination proof arrives. */
export async function cleanupFailedCloneTargetWithTreeProof(args: {
  gitTargetPath: string
  claimedTarget: ClaimedCloneTarget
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
          args.claimedTarget
        )
        return
      }
    }
  }
  await cleanupClaimedCloneTarget(args.gitTargetPath, args.claimedTarget, args.cancelRequested)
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
    const reason = errorMessage(error)
    throw new Error(
      `Clone failed: downloaded to ${staged.stagingPath} but could not move to ${clonePath}: ${reason}`
    )
  }
}

async function publishStagedCloneTarget(stagingPath: string, clonePath: string): Promise<void> {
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

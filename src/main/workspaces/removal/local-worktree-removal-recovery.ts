import {
  defaultBranchProtection,
  retainedDefaultBranch
} from '../../git/worktrees/removal/verified-merged-branch-guard'
import type { RemoveWorktreeResult } from '../../../shared/worktree/create-types'
import { readGitCommandFailureText } from '#shared/git/commands/git-command-failure-text'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import {
  assertWorktreeUnlockedForRemoval,
  CheckoutIdentityRefusal
} from '../../../shared/worktree/removal/removal'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import { formatWorktreeRemovalError, isOrphanedWorktreeError } from '../paths/worktree-logic'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import {
  normalizeLocalBranchRef,
  type GitWorktreeExecOptions,
  type VerifiedMergedBranchHead
} from '../../git/worktrees/worktree-operation-options'
import {
  deleteBranchOfUnregisteredWorktree,
  removeMissingWorktreeRegistration
} from '../../git/worktrees/removal/worktree-removal'
import {
  MissingCheckoutReappearedError,
  preserveStagedWorktreeDetachedHead
} from '../../git/worktrees/removal/missing-worktree-registration-removal'
import { tryRemoveEmptyHostDirectory } from '../../git/worktrees/removal/prunable-worktree-registration-removal'
import { getLocalWorktreePathAccess, removeLocalWorktreePath } from './local-worktree-filesystem'
import { readCheckoutMarkerState, readCheckoutRootState } from './worktree-removal-gitdir-identity'
import {
  assertWorktreeDoesNotContainRegisteredWorktree,
  isWorktreePathMissing
} from './worktree-removal-safety'
import { inspectFinderCleanupRoot } from '../../filesystem/host-tree-removal'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { removeWorktreeTrashPath, renameDirectoryToWorktreeTrash } from './worktree-trash-rename'
import { assertRemainingMarkerBelongsToRepoWorktree } from './local-worktree-leftover-marker-proof'
import { throwIfSignalAborted } from '../../../shared/concurrency/abort-signal-reason'

type LocalPartialRemovalRecoveryArgs = {
  error: unknown
  force: boolean
  /** Thrown instead of deleting a checkout Git had not begun to delete; null when the deletion is forced. */
  leftoverRefusal: Error | null
  canonicalWorktreePath: string
  repoPath: string
  localWorktreeGitOptions: GitWorktreeExecOptions
  registeredWorktree: Pick<GitWorktreeInfo, 'branch' | 'head' | 'locked' | 'lockReason'>
  deleteBranch: boolean
  verifiedMergedBranch?: VerifiedMergedBranchHead
  closeWatcher: (worktreePath: string) => Promise<void>
  signal?: AbortSignal
  /** Rechecks the folder is still the accepted checkout immediately before its files are deleted. */
  beforeLeftoverDelete?: () => Promise<void>
  /** Persists the sibling trash path before recursive deletion starts. */
  onTrashed?: (trashPath: string) => Promise<void>
  expectedMarker?: string
  forbidAnyMarker?: boolean
}

type StaleLocalWorktreeRegistrationArgs = Omit<
  LocalPartialRemovalRecoveryArgs,
  | 'error'
  | 'force'
  | 'leftoverRefusal'
  | 'closeWatcher'
  | 'signal'
  | 'beforeLeftoverDelete'
  | 'onTrashed'
  | 'expectedMarker'
  | 'forbidAnyMarker'
> & {
  force?: boolean
  discardSubmoduleWork?: boolean
  requireMissingCheckout?: boolean
}

async function preservedBranchResult({
  registeredWorktree,
  deleteBranch,
  repoPath,
  localWorktreeGitOptions
}: StaleLocalWorktreeRegistrationArgs): Promise<RemoveWorktreeResult> {
  const branchName = normalizeLocalBranchRef(registeredWorktree.branch)
  if (!branchName) {
    return { branchDeleted: false, branchDeleteOutcome: 'detached' }
  }
  if (!deleteBranch) {
    return { branchDeleted: false, branchDeleteOutcome: 'skipped' }
  }
  const head = registeredWorktree.head
  const protection = await defaultBranchProtection(repoPath, branchName, localWorktreeGitOptions)
  if (protection) {
    return retainedDefaultBranch(branchName, protection, head)
  }
  return {
    branchDeleted: false,
    branchDeleteOutcome: 'preserved',
    ...(head ? { preservedBranch: { branchName, head } } : {})
  }
}

function staleRegistrationRecoveryError(error: unknown, canonicalWorktreePath: string): Error {
  return new Error(
    `${formatWorktreeRemovalError(
      error,
      canonicalWorktreePath,
      true
    )} Git still has stale worktree registration. Retry deletion after resolving the Git registration error.`
  )
}

async function verifyGitWorktreeRegistrationRemoved(
  repoPath: string,
  localWorktreeGitOptions: GitWorktreeExecOptions,
  canonicalWorktreePath: string
): Promise<void> {
  try {
    const remainingWorktrees = await listWorktreesStrict(repoPath, localWorktreeGitOptions)
    if (
      remainingWorktrees.some((worktree) =>
        areWorktreePathsEqual(worktree.path, canonicalWorktreePath)
      )
    ) {
      throw new Error('Git still reports the worktree registration after cleanup.')
    }
  } catch (error) {
    throw staleRegistrationRecoveryError(error, canonicalWorktreePath)
  }
}

export function staleExistingWorktreeGuidance(worktreePath: string): string {
  return `Worktree at ${worktreePath} still exists on disk without a valid .git link. Run 'git worktree repair', or 'git worktree prune' if the folder is no longer a worktree.`
}

export async function removeStaleLocalWorktreeRegistration(
  args: StaleLocalWorktreeRegistrationArgs
): Promise<RemoveWorktreeResult> {
  assertWorktreeUnlockedForRemoval(args.registeredWorktree)

  const access = getLocalWorktreePathAccess(
    args.localWorktreeGitOptions,
    args.canonicalWorktreePath
  )
  if (!(await isWorktreePathMissing(args.canonicalWorktreePath, access.statPath))) {
    if (args.requireMissingCheckout) {
      return { replacementCheckoutAtPath: true }
    }
    throw new Error(staleExistingWorktreeGuidance(args.canonicalWorktreePath))
  }

  let detachedResult: RemoveWorktreeResult | undefined
  let sawStagedHead = false
  let removalError: unknown
  const parkStagedDetachedHead = (stagedDir: string | null) =>
    preserveStagedWorktreeDetachedHead(
      stagedDir,
      args.repoPath,
      args.canonicalWorktreePath,
      args.registeredWorktree,
      args.localWorktreeGitOptions
    )
  try {
    await removeMissingWorktreeRegistration(args.repoPath, args.canonicalWorktreePath, {
      ...args.localWorktreeGitOptions,
      ...(args.force && args.discardSubmoduleWork ? { force: true } : {}),
      // Park the staged admin entry's actual detached HEAD before disposal so a failure rolls back the rename.
      beforeDisposeStaged: async (stagedDir) => {
        sawStagedHead = true
        detachedResult = await parkStagedDetachedHead(stagedDir)
      }
    })
  } catch (error) {
    if (args.requireMissingCheckout && error instanceof MissingCheckoutReappearedError) {
      return { replacementCheckoutAtPath: true }
    }
    removalError = error
  }

  // Targeted remove respects locks acquired after listing; verify the row is gone.
  try {
    await verifyGitWorktreeRegistrationRemoved(
      args.repoPath,
      args.localWorktreeGitOptions,
      args.canonicalWorktreePath
    )
  } catch (verificationError) {
    throw removalError
      ? staleRegistrationRecoveryError(removalError, args.canonicalWorktreePath)
      : verificationError
  }
  if (detachedResult) {
    return detachedResult
  }
  if (!sawStagedHead) {
    const fallbackDetached = await parkStagedDetachedHead(null)
    if (fallbackDetached) {
      return fallbackDetached
    }
  }
  // Preserve the branch when Git may have detached the row before reporting a filesystem error.
  return preservedBranchResult(args)
}

export async function recoverPartialLocalWorktreeRemoval(
  args: LocalPartialRemovalRecoveryArgs
): Promise<RemoveWorktreeResult | undefined> {
  throwIfSignalAborted(args.signal)
  // Reject Git locks before recovery can recursively delete files.
  assertWorktreeUnlockedForRemoval(args.registeredWorktree)

  const recoverable = await isRecoverablePartialRemovalFailure(args)
  throwIfSignalAborted(args.signal)
  if (
    process.platform === 'darwin' &&
    args.localWorktreeGitOptions.checkoutRootId &&
    (recoverable || isOrphanedWorktreeError(args.error))
  ) {
    await inspectFinderCleanupRoot(
      args.canonicalWorktreePath,
      args.localWorktreeGitOptions.checkoutRootId
    )
  }
  if (!recoverable) {
    return undefined
  }
  // Watcher teardown awaits; pin the leftover first so a folder swapped in meanwhile is refused.
  const leftover = {
    root: await readCheckoutRootState(args.canonicalWorktreePath, args.localWorktreeGitOptions),
    marker: await readCheckoutMarkerState(args.canonicalWorktreePath, args.localWorktreeGitOptions)
  }
  throwIfSignalAborted(args.signal)
  // Git's record can vanish after Git refused, so a missing row alone doesn't prove that deleting had begun.
  if (args.leftoverRefusal && leftover.marker.kind !== 'absent' && !gitBeganDeleting(args.error)) {
    throw args.leftoverRefusal
  }
  // Release watcher handles before recursively finishing Git’s partial removal; abort if closing fails.
  await args.closeWatcher(args.canonicalWorktreePath)
  throwIfSignalAborted(args.signal)
  await args.beforeLeftoverDelete?.()
  const verifiedMarkerOptions = await assertRemainingMarkerBelongsToRepoWorktree(args, leftover)
  if (verifiedMarkerOptions) {
    try {
      // Markerless admissions never recursively delete files; remove an empty directory only and leave non-empty folders intact.
      if (args.forbidAnyMarker && verifiedMarkerOptions.forbidAnyMarker) {
        await tryRemoveEmptyHostDirectory(args.canonicalWorktreePath, {
          ...args.localWorktreeGitOptions,
          signal: args.signal
        })
      } else {
        const canRenameToTrash =
          !args.localWorktreeGitOptions.wslDistro &&
          !parseWslPath(args.canonicalWorktreePath) &&
          verifiedMarkerOptions.expectedMarker !== undefined
        if (canRenameToTrash) {
          const trashPath = await renameDirectoryToWorktreeTrash(args.canonicalWorktreePath, {
            expectedRoot: verifiedMarkerOptions.expectedRoot,
            expectedMarker: args.expectedMarker ?? verifiedMarkerOptions.expectedMarker
          })
          if (trashPath) {
            await args.onTrashed?.(trashPath)
            await removeWorktreeTrashPath(trashPath, args.signal)
          }
        } else {
          await removeLocalWorktreePath(
            args.canonicalWorktreePath,
            args.localWorktreeGitOptions,
            args.signal,
            {
              markerLast: true,
              expectedMarker: args.expectedMarker ?? verifiedMarkerOptions.expectedMarker,
              forbidAnyMarker: args.forbidAnyMarker || verifiedMarkerOptions.forbidAnyMarker,
              expectedRoot: verifiedMarkerOptions.expectedRoot,
              requireMarker: verifiedMarkerOptions.requireMarker
            }
          )
        }
      }
    } catch (error) {
      throwIfSignalAborted(args.signal)
      if (error instanceof CheckoutIdentityRefusal) {
        throw error
      }
      throw new Error(formatWorktreeRemovalError(error, args.canonicalWorktreePath, args.force))
    }
  }
  const { branch, head } = args.registeredWorktree
  const branchName = normalizeLocalBranchRef(branch)
  // Same merge-proof policy as a normal delete: merged branches go, unmerged ones are preserved.
  return deleteBranchOfUnregisteredWorktree(
    args.repoPath,
    args.canonicalWorktreePath,
    branchName ? { name: branchName, head } : null,
    {
      ...args.localWorktreeGitOptions,
      deleteBranch: args.deleteBranch,
      ...(args.verifiedMergedBranch ? { verifiedMergedBranch: args.verifiedMergedBranch } : {})
    }
  )
}

/** `git worktree remove` refuses with 128. It exits 255 and prints this only for a file it could not delete. */
function gitBeganDeleting(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error) || error.code !== 255) {
    return false
  }
  return /^error: failed to delete '/m.test(readGitCommandFailureText(error))
}

async function isRecoverablePartialRemovalFailure(
  args: LocalPartialRemovalRecoveryArgs
): Promise<boolean> {
  // Leave English orphan errors (Git refused before deleting) to the proven-orphan cleanup.
  if (
    typeof args.error !== 'object' ||
    args.error === null ||
    isOrphanedWorktreeError(args.error)
  ) {
    return false
  }

  let worktrees: GitWorktreeInfo[]
  try {
    worktrees = await listWorktreesStrict(args.repoPath, args.localWorktreeGitOptions)
  } catch {
    return false
  }
  // Localized error text cannot prove removal started; require the Git row to be absent.
  if (
    worktrees.some((worktree) => areWorktreePathsEqual(worktree.path, args.canonicalWorktreePath))
  ) {
    return false
  }
  // A worktree registered inside the checkout during Git's delete must not be removed with it.
  assertWorktreeDoesNotContainRegisteredWorktree(args.canonicalWorktreePath, worktrees)
  return true
}

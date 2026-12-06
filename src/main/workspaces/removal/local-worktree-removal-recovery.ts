import type { RemoveWorktreeResult } from '../../../shared/worktree/create-types'
import type { GitWorktreeInfo } from '../../../shared/worktree/types'
import {
  assertWorktreeUnlockedForRemoval,
  CheckoutIdentityRefusal,
  REGISTRATION_ONLY_REMOVAL_REFUSAL
} from '../../../shared/worktree/removal/removal'
import { areWorktreePathsEqual } from '../../git/worktrees/catalog/worktree-path-comparison'
import {
  formatWorktreeRemovalError,
  isOrphanedWorktreeError
} from '../../ipc/worktrees/paths/worktree-logic'
import { listWorktreesStrict } from '../../git/worktrees/catalog/worktree-listing'
import {
  normalizeLocalBranchRef,
  type GitWorktreeExecOptions
} from '../../git/worktrees/worktree-operation-options'
import {
  deleteBranchOfUnregisteredWorktree,
  removeMissingWorktreeRegistration
} from '../../git/worktrees/removal/worktree-removal'
import { tryRemoveEmptyHostDirectory } from '../../git/worktrees/removal/prunable-worktree-registration-removal'
import { isForeignLink } from '../../git/worktrees/removal/worktree-prune-guard'
import { isAlreadyRemovedWorktreePath } from '../../ipc/worktrees/removal/worktree-removal-filesystem'
import { getLocalWorktreePathAccess, removeLocalWorktreePath } from './local-worktree-filesystem'
import { readCheckoutMarkerState, readCheckoutRootState } from './worktree-removal-gitdir-identity'
import {
  assertWorktreeDoesNotContainRegisteredWorktree,
  isWorktreePathMissing
} from './worktree-removal-safety'
import { removeHostTree } from '../../filesystem/host-tree-removal'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'
import { renameDirectoryToWorktreeTrash } from './worktree-trash'
import { assertRemainingMarkerBelongsToRepoWorktree } from './local-worktree-leftover-marker-proof'
import { throwIfSignalAborted } from '../../../shared/concurrency/abort-signal-reason'

type LocalPartialRemovalRecoveryArgs = {
  error: unknown
  force: boolean
  canonicalWorktreePath: string
  repoPath: string
  localWorktreeGitOptions: GitWorktreeExecOptions
  registeredWorktree: Pick<GitWorktreeInfo, 'branch' | 'head' | 'locked' | 'lockReason'>
  deleteBranch: boolean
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
  | 'closeWatcher'
  | 'signal'
  | 'beforeLeftoverDelete'
  | 'onTrashed'
  | 'expectedMarker'
  | 'forbidAnyMarker'
> & {
  /** Runs once the folder is proven missing, before Git forgets the checkout. */
  stopPtys?: () => Promise<void>
  assertCanRemoveRegistration?: () => void
}

function preservedBranchResult(
  registeredWorktree: Pick<GitWorktreeInfo, 'branch' | 'head'>,
  deleteBranch: boolean
): RemoveWorktreeResult {
  if (!deleteBranch || !registeredWorktree.branch || !registeredWorktree.head) {
    return {}
  }
  return {
    preservedBranch: {
      branchName: registeredWorktree.branch.replace(/^refs\/heads\//, ''),
      head: registeredWorktree.head
    }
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

/**
 * Unregistering deletes Git's admin dir, which may hold a detached checkout's only HEAD. Native
 * Windows Git lists a WSL-authored checkout's POSIX path as prunable because it cannot see it.
 */
export function canUnregisterMissingCheckout(
  worktree: Pick<GitWorktreeInfo, 'path' | 'branch' | 'isMainWorktree'>,
  localWorktreeGitOptions: GitWorktreeExecOptions
): boolean {
  const nativeWindowsGit = process.platform === 'win32' && !localWorktreeGitOptions.wslDistro
  return (
    !worktree.isMainWorktree &&
    Boolean(worktree.branch) &&
    !(nativeWindowsGit && isForeignLink(worktree.path, false))
  )
}

export async function assertRegistrationOnlyTarget(
  registeredWorktree: GitWorktreeInfo | null,
  localWorktreeGitOptions: GitWorktreeExecOptions
): Promise<void> {
  if (
    !registeredWorktree ||
    !canUnregisterMissingCheckout(registeredWorktree, localWorktreeGitOptions)
  ) {
    throw new Error(REGISTRATION_ONLY_REMOVAL_REFUSAL)
  }
  if (!(await isAlreadyRemovedWorktreePath(registeredWorktree.path, localWorktreeGitOptions))) {
    throw new Error(
      `Orca could not confirm the checkout at ${registeredWorktree.path} is still missing, so it removed nothing. Refresh to review it before removing.`
    )
  }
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
    throw new Error(staleExistingWorktreeGuidance(args.canonicalWorktreePath))
  }
  await args.stopPtys?.()
  args.assertCanRemoveRegistration?.()

  let result: RemoveWorktreeResult | undefined
  let removalError: unknown
  try {
    await removeMissingWorktreeRegistration(args.repoPath, args.canonicalWorktreePath, {
      ...args.localWorktreeGitOptions,
      assertCanRemoveRegistration: args.assertCanRemoveRegistration
    })
    result = preservedBranchResult(args.registeredWorktree, args.deleteBranch)
  } catch (error) {
    if (error instanceof CheckoutIdentityRefusal) {
      throw error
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
  args.assertCanRemoveRegistration?.()
  // Preserve the branch when Git may have detached the row before reporting a filesystem error.
  return result ?? preservedBranchResult(args.registeredWorktree, args.deleteBranch)
}

export async function recoverPartialLocalWorktreeRemoval(
  args: LocalPartialRemovalRecoveryArgs
): Promise<RemoveWorktreeResult | undefined> {
  throwIfSignalAborted(args.signal)
  // Reject Git locks before recovery can recursively delete files.
  assertWorktreeUnlockedForRemoval(args.registeredWorktree)

  const recoverable = await isRecoverablePartialRemovalFailure(args)
  throwIfSignalAborted(args.signal)
  if (!recoverable) {
    return undefined
  }

  // Watcher teardown awaits; pin the leftover first so a folder swapped in meanwhile is refused.
  const leftover = {
    root: await readCheckoutRootState(args.canonicalWorktreePath, args.localWorktreeGitOptions),
    marker: await readCheckoutMarkerState(args.canonicalWorktreePath, args.localWorktreeGitOptions)
  }
  throwIfSignalAborted(args.signal)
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
            await removeHostTree(trashPath, { signal: args.signal })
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
  // Same -d policy as a normal delete: merged branches go, unmerged ones are preserved.
  return deleteBranchOfUnregisteredWorktree(
    args.repoPath,
    args.canonicalWorktreePath,
    args.deleteBranch && branch ? { name: normalizeLocalBranchRef(branch), head } : null,
    args.localWorktreeGitOptions
  )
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

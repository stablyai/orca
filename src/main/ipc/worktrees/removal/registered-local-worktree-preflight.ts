import type { Repo } from '../../../../shared/repository/repo-types'
import { errorMessage } from '../../../../shared/errors/error-message'
import {
  assertWorktreeUnlockedForRemoval,
  CheckoutIdentityRefusal,
  SUBMODULE_REMOVAL_REFUSAL,
  unconfirmedCheckoutAtPathError
} from '../../../../shared/worktree/removal/removal'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { listWorktreesStrict } from '../../../git/worktrees/catalog/worktree-listing'
import { findExistingWorktreeSymlinkPaths } from '../../../git/worktrees/content-paths/worktree-symlink-detection'
import { hasLinkedWorktreeSubmoduleStore } from '../../../git/worktrees/removal/prunable-worktree-registration-removal'
import {
  authorizeWindowsCheckout,
  nativeWindowsMarkerMissing,
  usesNativeWindowsRemoval
} from '../../../git/worktrees/removal/windows-worktree-removal'
import { assertWorktreeCleanForRemoval } from '../../../git/worktrees/removal/worktree-removal-preflight'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  captureAcceptedCheckoutGuard,
  isAcceptedMarkerStillPresent,
  type AcceptedCheckoutGuard
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { assertGitCanRemoveMarker } from '../../../workspaces/removal/symlinked-git-marker'
import { removeWorktreeLinkedPaths } from '../linked-paths/worktree-symlinks'
import { CLIENT_REMOVAL_HOME } from '../../../workspaces/removal/worktree-removal-home-guard'
import {
  assertWorktreeDoesNotContainRegisteredWorktree,
  findRegisteredDeletableWorktree
} from '../../../workspaces/removal/worktree-removal-safety'
import {
  formatWorktreeRemovalError,
  isOrphanCompatiblePreflightError
} from '../paths/worktree-logic'
import { isAlreadyRemovedWorktreePath } from './worktree-removal-filesystem'

/** Null when the checkout and its Git row are already gone, e.g. the archive hook removed them. */
export async function prepareRegisteredLocalWorktreeRemoval(args: {
  repo: Repo
  registeredWorktree: GitWorktreeInfo
  force: boolean
  localOptions: LocalProjectWorktreeGitOptions
  hasLocalOptions: boolean
  checkoutGuard?: Pick<AcceptedCheckoutGuard, 'gitdir'>
  linkedPaths: readonly string[]
  beforeUnlockCheck?: (refreshed: GitWorktreeInfo) => void
  /**
   * Rows just listed by this removal when zero async I/O, Git mutations, or queue waits occurred
   * since listing; omit whenever any hook, unlock, stat, companion check, or wait ran in between.
   */
  prelistedWorktrees?: readonly GitWorktreeInfo[]
}): Promise<{
  refreshed: GitWorktreeInfo
  guard: AcceptedCheckoutGuard
  markerMissing: boolean
  removeLinkedPaths: () => Promise<void>
} | null> {
  const { repo, registeredWorktree, force, localOptions, hasLocalOptions, linkedPaths } = args
  const canonicalWorktreePath = registeredWorktree.path
  const refreshedWorktrees =
    args.prelistedWorktrees ??
    (hasLocalOptions
      ? await listWorktreesStrict(repo.path, localOptions)
      : await listWorktreesStrict(repo.path))
  const refreshed = findRegisteredDeletableWorktree(
    repo.path,
    canonicalWorktreePath,
    refreshedWorktrees,
    CLIENT_REMOVAL_HOME
  )
  if (!refreshed) {
    const { branch, head } = registeredWorktree
    // A row still on this branch (or, when detached, at this commit) means the worktree moved.
    if (
      !refreshedWorktrees.some(
        (worktree) => worktree.branch === branch && (branch !== '' || worktree.head === head)
      ) &&
      (await isAlreadyRemovedWorktreePath(canonicalWorktreePath, localOptions))
    ) {
      return null
    }
    throw new Error(
      `Worktree registration changed during deletion: ${canonicalWorktreePath}. Retry deletion.`
    )
  }
  args.beforeUnlockCheck?.(refreshed)
  try {
    // Archive hooks can race external Git locks; recheck before destructive teardown.
    assertWorktreeUnlockedForRemoval(refreshed)
  } catch (error) {
    throw new Error(formatWorktreeRemovalError(error, canonicalWorktreePath, force))
  }
  const acceptedGuard = await captureAcceptedCheckoutGuard(
    canonicalWorktreePath,
    localOptions,
    args.checkoutGuard
  )
  // Teardown can add a nested worktree without changing the marker; re-list before deleting files.
  const guard: AcceptedCheckoutGuard = {
    ...acceptedGuard,
    verify: async () => {
      await acceptedGuard.verify()
      await assertNoNestedWorktreeBeforeDeletion(
        repo.path,
        canonicalWorktreePath,
        localOptions,
        hasLocalOptions
      )
    }
  }
  // After the archive hook had its chance to restore the gitdir file, before any teardown.
  assertGitCanRemoveMarker(canonicalWorktreePath, guard.gitdir)
  const ignoredLinkedPaths = force
    ? []
    : await findExistingWorktreeSymlinkPaths(canonicalWorktreePath, linkedPaths, localOptions)
  const markerMissing = await nativeWindowsMarkerMissing(canonicalWorktreePath, localOptions)
  await assertRegisteredLocalWorktreePreflight(
    repo.path,
    canonicalWorktreePath,
    refreshed,
    force,
    localOptions,
    hasLocalOptions,
    ignoredLinkedPaths,
    markerMissing,
    guard.markerOptions
  )
  return {
    refreshed,
    guard,
    markerMissing,
    removeLinkedPaths: () =>
      removeVerifiedWorktreeLinkedPaths(
        canonicalWorktreePath,
        linkedPaths,
        guard,
        markerMissing,
        localOptions
      )
  }
}

async function assertNoNestedWorktreeBeforeDeletion(
  repoPath: string,
  canonicalWorktreePath: string,
  localOptions: LocalProjectWorktreeGitOptions,
  hasLocalOptions: boolean
): Promise<void> {
  const listingOptions = hasLocalOptions
    ? { ...localOptions, includeCreatePreparations: true }
    : { includeCreatePreparations: true }
  const worktrees = await listWorktreesStrict(repoPath, listingOptions).catch(() => {
    throw unconfirmedCheckoutAtPathError(canonicalWorktreePath)
  })
  try {
    assertWorktreeDoesNotContainRegisteredWorktree(canonicalWorktreePath, worktrees)
  } catch (error) {
    throw new CheckoutIdentityRefusal(errorMessage(error))
  }
}

export async function assertRegisteredLocalWorktreePreflight(
  repoPath: string,
  canonicalWorktreePath: string,
  worktree: GitWorktreeInfo,
  force: boolean,
  localOptions: LocalProjectWorktreeGitOptions,
  hasLocalOptions: boolean,
  ignoredLinkedPaths: readonly string[],
  markerMissing: boolean,
  markerOptions: { expectedMarker?: string; forbidAnyMarker?: boolean } = {}
): Promise<void> {
  try {
    if (markerOptions.forbidAnyMarker) {
      // A dead markerless worktree's admin directory can still hold initialized submodule repositories.
      if (
        !force &&
        (await hasLinkedWorktreeSubmoduleStore(repoPath, canonicalWorktreePath, localOptions))
      ) {
        throw new Error(SUBMODULE_REMOVAL_REFUSAL)
      }
      return
    }
    if (usesNativeWindowsRemoval(canonicalWorktreePath, localOptions)) {
      await authorizeWindowsCheckout(
        repoPath,
        canonicalWorktreePath,
        force,
        {
          ...localOptions,
          ...markerOptions,
          knownRemovedWorktree: worktree,
          ignoredUntrackedPaths: ignoredLinkedPaths
        },
        true
      )
    } else if (!markerMissing) {
      await (hasLocalOptions
        ? assertWorktreeCleanForRemoval(canonicalWorktreePath, force, {
            ...localOptions,
            ...(ignoredLinkedPaths.length > 0 ? { ignoredUntrackedPaths: ignoredLinkedPaths } : {})
          })
        : ignoredLinkedPaths.length > 0
          ? assertWorktreeCleanForRemoval(canonicalWorktreePath, force, {
              ignoredUntrackedPaths: ignoredLinkedPaths
            })
          : assertWorktreeCleanForRemoval(canonicalWorktreePath, force))
    }
  } catch (error) {
    // A refusal names the path, which may itself contain text the orphan classifier matches.
    if (error instanceof CheckoutIdentityRefusal) {
      throw error
    }
    if (!isOrphanCompatiblePreflightError(error)) {
      throw new Error(formatWorktreeRemovalError(error, canonicalWorktreePath, force))
    }
    // Git may discover orphaning after preflight; recursive fallback still requires strict PTY teardown.
  }
}

/** Unlink shared links only while the exact accepted `.git` marker file still proves checkout ownership. */
export async function removeVerifiedWorktreeLinkedPaths(
  canonicalWorktreePath: string,
  linkedPaths: readonly string[],
  guard: AcceptedCheckoutGuard,
  markerMissing: boolean,
  localOptions: LocalProjectWorktreeGitOptions
): Promise<void> {
  if (
    !markerMissing &&
    !guard.markerOptions.forbidAnyMarker &&
    linkedPaths.length > 0 &&
    (await isAcceptedMarkerStillPresent(canonicalWorktreePath, guard.gitdir, localOptions))
  ) {
    await removeWorktreeLinkedPaths(canonicalWorktreePath, linkedPaths)
  }
}

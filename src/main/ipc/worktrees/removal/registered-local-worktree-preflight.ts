import type { Repo } from '../../../../shared/repository/repo-types'
import {
  assertWorktreeUnlockedForRemoval,
  CheckoutIdentityRefusal,
  SUBMODULE_REMOVAL_REFUSAL
} from '../../../../shared/worktree/removal/removal'
import type { GitWorktreeInfo } from '../../../../shared/worktree/types'
import { listVisibleWorktreeGraphStrict } from '../../../git/worktrees/catalog/worktree-listing'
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
import { removeWorktreeLinkedPaths } from '../linked-paths/worktree-symlinks'
import { CLIENT_REMOVAL_HOME } from '../../../workspaces/removal/worktree-removal-home-guard'
import { findRegisteredDeletableWorktree } from '../../../workspaces/removal/worktree-removal-safety'
import {
  formatWorktreeRemovalError,
  isOrphanCompatiblePreflightError
} from '../paths/worktree-logic'
import { captureWorktreeGraphMutationFence } from '../../../workspaces/removal/worktree-graph-mutation-fence'
import { isAlreadyRemovedWorktreePath } from './worktree-removal-filesystem'

/** Null when the checkout and its Git row are already gone, e.g. the archive hook removed them. */
export async function prepareRegisteredLocalWorktreeRemoval(args: {
  repo: Repo
  registeredWorktree: GitWorktreeInfo
  force: boolean
  localOptions: LocalProjectWorktreeGitOptions
  hasLocalOptions: boolean
  linkedPaths: readonly string[]
  beforeUnlockCheck?: (refreshed: GitWorktreeInfo) => void
  /** Pre-listed rows from this removal when no archive hook or Git mutation ran since. */
  prelistedWorktrees?: readonly GitWorktreeInfo[]
  /** Mutation fence captured before `prelistedWorktrees`; re-verified here to catch external Git writes. */
  prelistedMutationFence?: string | null
}): Promise<{
  refreshed: GitWorktreeInfo
  guard: AcceptedCheckoutGuard
  markerMissing: boolean
  removeLinkedPaths: () => Promise<void>
} | null> {
  const { repo, registeredWorktree, force, localOptions, hasLocalOptions, linkedPaths } = args
  const canonicalWorktreePath = registeredWorktree.path
  const canReusePrelisted =
    args.prelistedWorktrees !== undefined &&
    typeof args.prelistedMutationFence === 'string' &&
    (await captureWorktreeGraphMutationFence(repo.path, canonicalWorktreePath, localOptions)) ===
      args.prelistedMutationFence
  const refreshedWorktrees = canReusePrelisted
    ? args.prelistedWorktrees!
    : hasLocalOptions
      ? await listVisibleWorktreeGraphStrict(repo.path, localOptions)
      : await listVisibleWorktreeGraphStrict(repo.path)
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
  const guard = await captureAcceptedCheckoutGuard(canonicalWorktreePath, localOptions)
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

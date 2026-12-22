import { resolveGitCommonDirectory } from '../../../../shared/git/metadata/git-common-directory'
import { lstat, realpath } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { doesLinkedWorktreeAdminMatchPath } from '../../../../shared/git/worktrees/git-worktree-admin'
import { wslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import type { OrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { ArchiveHookOverride } from '../../../../shared/worktree/removal/archive-hook-removal-gate'
import type { ArchiveProjectStore } from '../../../workspace-hooks/archive-project-env'
import { runHook } from '../../../workspace-hooks/hooks'
import { gateWorktreeRemovalOnArchiveHook } from '../../../workspaces/removal/worktree-archive-hook-gate'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  assertWorktreeUnlockedForRemoval,
  createLockedWorktreeRemovalError,
  differentCheckoutAtPathError,
  PreflightWorktreeLockError,
  CheckoutIdentityRefusal,
  SUBMODULE_REMOVAL_REFUSAL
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
import {
  assertWorktreeCleanForRemoval,
  WorktreeStatusRefusal
} from '../../../git/worktrees/removal/worktree-removal-preflight'
import {
  getErrorCode,
  type WorktreeRemovalPreflightOptions
} from '../../../git/worktrees/worktree-operation-options'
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
  findRegisteredDeletableWorktree,
  getRegisteredDeletableWorktree
} from '../../../workspaces/removal/worktree-removal-safety'
import {
  formatWorktreeRemovalError,
  isOrphanCompatiblePreflightError
} from '../paths/worktree-logic'
import { isAlreadyRemovedWorktreePath } from './worktree-removal-filesystem'

// The initial listing can outlive a lock change. Check just this checkout on the common path.
export async function canReuseUnlockedListing(
  repo: Repo,
  checkout: GitWorktreeInfo,
  marker?: string
): Promise<boolean> {
  if (!marker || checkout.locked || wslDistroForPath(repo.path)) {
    return false
  }
  const admin = resolve(checkout.path, marker.slice(0, marker.lastIndexOf('#')))
  try {
    if (dirname(admin) !== join(repo.path, '.git', 'worktrees')) {
      const common = await resolveGitCommonDirectory(repo.path)
      if (
        !common ||
        (await realpath(dirname(admin))) !== (await realpath(join(common, 'worktrees')))
      ) {
        return false
      }
    }
    if (!(await doesLinkedWorktreeAdminMatchPath(admin, checkout.path))) {
      return false
    }
  } catch {
    return false
  }
  return lstat(join(admin, 'locked')).then(
    () => false,
    (error: unknown) => getErrorCode(error) === 'ENOENT'
  )
}

export async function runRegisteredArchiveHook(args: {
  repo: Repo
  path: string
  worktreeId: string
  localOptions?: LocalProjectWorktreeGitOptions
  hooks: OrcaHooks
  projectStore: ArchiveProjectStore
  allowFailure: boolean
  checkoutGuard?: Pick<AcceptedCheckoutGuard, 'gitdir'>
  verifyInstance?: () => void
}): Promise<ArchiveHookOverride | undefined> {
  const { repo, path, localOptions } = args
  const markerOptions = { ...localOptions, forArchiveHook: true }
  const accepted = args.checkoutGuard ?? (await captureAcceptedCheckoutGuard(path, markerOptions))
  const result = await runHook('archive', path, repo, undefined, localOptions, {
    identity: { worktreeId: args.worktreeId },
    hooks: args.hooks,
    projectStore: args.projectStore,
    verifyCheckout: async () => {
      const guard = await captureAcceptedCheckoutGuard(path, markerOptions, accepted)
      const rows = await listWorktreesStrict(repo.path, localOptions)
      const current = getRegisteredDeletableWorktree(repo.path, path, rows, CLIENT_REMOVAL_HOME)
      if (current.locked) {
        throw new PreflightWorktreeLockError(
          createLockedWorktreeRemovalError(current.lockReason).message
        )
      }
      // Git can't atomically rule out a new lock. Don't run a hook in a checkout swapped during the listing.
      if (!(await isAcceptedMarkerStillPresent(path, guard.gitdir, markerOptions))) {
        throw differentCheckoutAtPathError(path)
      }
      args.verifyInstance?.()
    }
  })
  return gateWorktreeRemovalOnArchiveHook({
    worktreePath: path,
    result,
    allowFailure: args.allowFailure
  })
}

/** Null when the checkout and its Git row are already gone, e.g. the archive hook removed them. */
export async function prepareRegisteredLocalWorktreeRemoval(args: {
  repo: Repo
  registeredWorktree: GitWorktreeInfo
  force: boolean
  discardSubmoduleWork?: boolean
  localOptions: LocalProjectWorktreeGitOptions
  hasLocalOptions: boolean
  checkoutGuard?: Pick<AcceptedCheckoutGuard, 'gitdir'>
  linkedPaths: readonly string[]
  canSkipLocked?: boolean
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
    // A hook may already have changed the checkout. Only a pre-hook refusal is a clean skip.
    const message = formatWorktreeRemovalError(error, canonicalWorktreePath, force)
    throw args.canSkipLocked ? new PreflightWorktreeLockError(message) : new Error(message)
  }
  const guard = await captureAcceptedCheckoutGuard(
    canonicalWorktreePath,
    localOptions,
    args.checkoutGuard
  )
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
    guard.markerOptions,
    args.discardSubmoduleWork ?? false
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
  markerOptions: { expectedMarker?: string; forbidAnyMarker?: boolean } = {},
  discardSubmoduleWork = false
): Promise<void> {
  try {
    if (markerOptions.forbidAnyMarker) {
      // A dead markerless worktree's admin directory can still hold initialized submodule repositories.
      if (
        !discardSubmoduleWork &&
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
          ignoredUntrackedPaths: ignoredLinkedPaths,
          discardSubmoduleWork
        },
        true
      )
    } else if (!markerMissing) {
      const preflightOptions: WorktreeRemovalPreflightOptions = {
        ...(hasLocalOptions ? localOptions : {}),
        ...(ignoredLinkedPaths.length > 0 ? { ignoredUntrackedPaths: ignoredLinkedPaths } : {}),
        ...(discardSubmoduleWork ? { discardSubmoduleWork: true } : {})
      }
      await (Object.keys(preflightOptions).length > 0
        ? assertWorktreeCleanForRemoval(canonicalWorktreePath, force, preflightOptions)
        : assertWorktreeCleanForRemoval(canonicalWorktreePath, force))
    }
  } catch (error) {
    // A refusal names the path, which may itself contain text the orphan classifier matches.
    if (error instanceof CheckoutIdentityRefusal) {
      throw error
    }
    if (error instanceof WorktreeStatusRefusal) {
      throw new Error(
        [error.message, canonicalWorktreePath, error.stdout?.trim()].filter(Boolean).join('\n')
      )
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

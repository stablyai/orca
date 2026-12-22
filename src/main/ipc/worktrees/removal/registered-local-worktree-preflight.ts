import {
  canReuseUnlockedListing,
  probeWorktreeLock,
  refreshRemovalRegistration
} from '../../../workspaces/removal/worktree-removal-lock'
import type { OrcaHooks } from '../../../../shared/workspace-setup/orca-yaml-hook-types'
import type { ArchiveHookOverride } from '../../../../shared/worktree/removal/archive-hook-removal-gate'
import type { ArchiveProjectStore } from '../../../workspace-hooks/archive-project-env'
import { runHook } from '../../../workspace-hooks/hooks'
import { gateWorktreeRemovalOnArchiveHook } from '../../../workspaces/removal/worktree-archive-hook-gate'
import type { Repo } from '../../../../shared/repository/repo-types'
import {
  createLockedWorktreeRemovalError,
  differentCheckoutAtPathError,
  unconfirmedCheckoutAtPathError,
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
import type { WorktreeRemovalPreflightOptions } from '../../../git/worktrees/worktree-operation-options'
import type { LocalProjectWorktreeGitOptions } from '../../../workspaces/execution-host/project-runtime-git-options'
import {
  captureAcceptedCheckoutGuard,
  isAcceptedMarkerStillPresent,
  type AcceptedCheckoutGuard
} from '../../../workspaces/removal/worktree-removal-gitdir-identity'
import { assertGitCanRemoveMarker } from '../../../workspaces/removal/symlinked-git-marker'
import { removeWorktreeLinkedPaths } from '../linked-paths/worktree-symlinks'
import { CLIENT_REMOVAL_HOME } from '../../../workspaces/removal/worktree-removal-home-guard'
import { findRegisteredDeletableWorktree } from '../../../workspaces/removal/worktree-removal-safety'
import {
  formatWorktreeRemovalError,
  isOrphanCompatiblePreflightError
} from '../paths/worktree-logic'
import { isAlreadyRemovedWorktreePath } from './worktree-removal-filesystem'

export function assertPreflightUnlocked(
  row: GitWorktreeInfo,
  force: boolean,
  canSkip = false
): void {
  if (row.locked) {
    const error = createLockedWorktreeRemovalError(row.lockReason)
    const message = formatWorktreeRemovalError(error, row.path, force)
    throw canSkip ? new PreflightWorktreeLockError(message) : new Error(message)
  }
}

export async function runRegisteredArchiveHook(args: {
  repo: Repo
  registeredWorktree: GitWorktreeInfo
  worktreeId: string
  localOptions?: LocalProjectWorktreeGitOptions
  hooks: OrcaHooks
  projectStore: ArchiveProjectStore
  allowFailure: boolean
  checkoutGuard?: Pick<AcceptedCheckoutGuard, 'gitdir'>
  verifyInstance?: () => void
}): Promise<ArchiveHookOverride | undefined> {
  const { repo, registeredWorktree, localOptions } = args
  const path = registeredWorktree.path
  const markerOptions = { ...localOptions, recognizeAnnexLink: true }
  const accepted = args.checkoutGuard ?? (await captureAcceptedCheckoutGuard(path, markerOptions))
  const result = await runHook('archive', path, repo, undefined, localOptions, {
    identity: { worktreeId: args.worktreeId },
    hooks: args.hooks,
    projectStore: args.projectStore,
    verifyCheckout: async () => {
      const guard = await captureAcceptedCheckoutGuard(path, markerOptions, accepted)
      if (!(await canReuseUnlockedListing(repo, registeredWorktree, guard.gitdir, localOptions))) {
        const current = await refreshRemovalRegistration(repo, path, localOptions)
        const lock = current.locked
          ? 'locked'
          : await probeWorktreeLock(repo, current, guard.gitdir, localOptions)
        if (lock === 'locked') {
          throw new PreflightWorktreeLockError(
            createLockedWorktreeRemovalError(current.lockReason).message
          )
        }
        // Another repo may now own this path while the old repo still lists it as unlocked.
        if (lock === 'unknown') {
          throw unconfirmedCheckoutAtPathError(path)
        }
      }
      // Git can't atomically rule out a new lock. Don't run a hook in a checkout swapped during the lock check.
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
  verifyUnlocked: () => Promise<void>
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
  // After a hook has run, even a lock refusal must report failure instead of a clean skip.
  assertPreflightUnlocked(refreshed, force, args.canSkipLocked)
  const guard = await captureAcceptedCheckoutGuard(
    canonicalWorktreePath,
    { ...localOptions, recognizeAnnexLink: true },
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
    verifyUnlocked: async () => {
      // Git status and the watcher gate can outlive the lock state we first accepted.
      const lock = await probeWorktreeLock(repo, refreshed, guard.gitdir, localOptions)
      if (lock === 'unlocked') {
        return
      }
      const current = await refreshRemovalRegistration(repo, canonicalWorktreePath, localOptions)
      if (lock === 'locked' || current.locked) {
        const error = createLockedWorktreeRemovalError(current.lockReason)
        const message = formatWorktreeRemovalError(error, canonicalWorktreePath, force)
        throw args.canSkipLocked ? new PreflightWorktreeLockError(message) : new Error(message)
      }
    },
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
